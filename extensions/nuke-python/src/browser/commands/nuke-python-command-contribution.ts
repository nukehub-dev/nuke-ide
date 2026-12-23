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
 * Commands, menus and editor toolbar contributions for Nuke Python.
 *
 * Commands are always registered for the palette. Visible editor context menu
 * and toolbar actions are gated on `nukePython.toolsActive`, which is true
 * only in the `bridge` and `native` action-owner profiles: `legacy` and
 * `native-with-python` keep the Microsoft Python plugin in charge and
 * `minimal` prunes optional native extensions. No command executes Python
 * work on workbench boot or folder open.
 *
 * @module nuke-python/browser/commands
 */

import { inject, injectable } from '@theia/core/shared/inversify';
import { Command, CommandContribution, CommandRegistry, MenuContribution, MenuModelRegistry } from '@theia/core/lib/common';
import type { URI } from '@theia/core/lib/common/uri';
import { FileUri } from '@theia/core/lib/common/file-uri';
import { OS } from '@theia/core/lib/common/os';
import { MessageService } from '@theia/core/lib/common/message-service';
import { QuickPickValue } from '@theia/core/lib/common/quick-pick-service';
import { QuickInputService, QuickPickService } from '@theia/core/lib/browser/quick-input';
import { EditorManager, EditorWidget } from '@theia/editor/lib/browser';
import { EDITOR_CONTEXT_MENU } from '@theia/editor/lib/browser';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { WorkspaceTrustService } from '@theia/workspace/lib/browser/workspace-trust-service';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { ProblemManager } from '@theia/markers/lib/browser';
import { TerminalService } from '@theia/terminal/lib/browser/base/terminal-service';
import { TabBarToolbarContribution, TabBarToolbarRegistry } from '@theia/core/lib/browser/shell/tab-bar-toolbar';
import { EnvironmentActionsHelper, NukeCoreService } from 'nuke-core/lib/browser/services';
import { NukeMenus } from 'nuke-core/lib/browser/nuke-core-menus';
import type { PythonTargetRef } from 'nuke-core/lib/common/python-target-protocol';
import {
    PythonExitEvent,
    PythonLintRequest,
    PythonOutputEvent,
    PythonReplExecuteResult,
    PythonReplStartRequest,
    PythonReplStartResult,
    PythonStopResult
} from '../../common/nuke-python-protocol';
import { NukePythonFrontendService } from '../nuke-python-frontend-service';
import { NukePythonOutputController } from '../nuke-python-output-controller';
import { NukePythonPreferences } from '../nuke-python-preferences';
import { NukePythonLanguageServerController } from '../intelligence/nuke-python-language-server-controller';
import {
    buildFileRunRequest,
    EDITOR_MENU_WHEN,
    EDITOR_TOOLBAR_WHEN,
    environmentActivationCommand,
    extractSelectionSource,
    findContainingRoot,
    formatPytestDiscoverySummary,
    formatPytestRunSummary,
    isPythonDocument,
    isTestFilePath,
    mapLintDiagnosticsToProblems,
    matchEnvironmentForTarget,
    NUKE_PYTHON_COMMAND_CATEGORY,
    NUKE_PYTHON_COMMAND_IDS,
    NUKE_PYTHON_COMMAND_LABELS,
    RUFF_MARKER_OWNER,
    TOOLS_MENU_ACTIVE_WHEN,
    validatePytestInputTarget
} from './nuke-python-command-model';

type PythonToolKind = 'file' | 'repl' | 'pytest';
type DirtyPromptChoice = 'save' | 'saved' | 'cancel';

/** Command definitions registered by Nuke Python. */
export const NUKE_PYTHON_COMMANDS: Record<keyof typeof NUKE_PYTHON_COMMAND_IDS, Command> = {
    runFile: {
        id: NUKE_PYTHON_COMMAND_IDS.runFile,
        label: NUKE_PYTHON_COMMAND_LABELS.runFile,
        category: NUKE_PYTHON_COMMAND_CATEGORY
    },
    runSelection: {
        id: NUKE_PYTHON_COMMAND_IDS.runSelection,
        label: NUKE_PYTHON_COMMAND_LABELS.runSelection,
        category: NUKE_PYTHON_COMMAND_CATEGORY
    },
    openTerminal: {
        id: NUKE_PYTHON_COMMAND_IDS.openTerminal,
        label: NUKE_PYTHON_COMMAND_LABELS.openTerminal,
        category: NUKE_PYTHON_COMMAND_CATEGORY
    },
    startRepl: {
        id: NUKE_PYTHON_COMMAND_IDS.startRepl,
        label: NUKE_PYTHON_COMMAND_LABELS.startRepl,
        category: NUKE_PYTHON_COMMAND_CATEGORY
    },
    stop: {
        id: NUKE_PYTHON_COMMAND_IDS.stop,
        label: NUKE_PYTHON_COMMAND_LABELS.stop,
        category: NUKE_PYTHON_COMMAND_CATEGORY
    },
    stopAll: {
        id: NUKE_PYTHON_COMMAND_IDS.stopAll,
        label: NUKE_PYTHON_COMMAND_LABELS.stopAll,
        category: NUKE_PYTHON_COMMAND_CATEGORY
    },
    formatDocument: {
        id: NUKE_PYTHON_COMMAND_IDS.formatDocument,
        label: NUKE_PYTHON_COMMAND_LABELS.formatDocument,
        category: NUKE_PYTHON_COMMAND_CATEGORY
    },
    lintDocument: {
        id: NUKE_PYTHON_COMMAND_IDS.lintDocument,
        label: NUKE_PYTHON_COMMAND_LABELS.lintDocument,
        category: NUKE_PYTHON_COMMAND_CATEGORY
    },
    discoverTests: {
        id: NUKE_PYTHON_COMMAND_IDS.discoverTests,
        label: NUKE_PYTHON_COMMAND_LABELS.discoverTests,
        category: NUKE_PYTHON_COMMAND_CATEGORY
    },
    runTests: {
        id: NUKE_PYTHON_COMMAND_IDS.runTests,
        label: NUKE_PYTHON_COMMAND_LABELS.runTests,
        category: NUKE_PYTHON_COMMAND_CATEGORY
    },
    startLanguageServer: {
        id: NUKE_PYTHON_COMMAND_IDS.startLanguageServer,
        label: NUKE_PYTHON_COMMAND_LABELS.startLanguageServer,
        category: NUKE_PYTHON_COMMAND_CATEGORY
    },
    stopLanguageServer: {
        id: NUKE_PYTHON_COMMAND_IDS.stopLanguageServer,
        label: NUKE_PYTHON_COMMAND_LABELS.stopLanguageServer,
        category: NUKE_PYTHON_COMMAND_CATEGORY
    },
    showLanguageServerStatus: {
        id: NUKE_PYTHON_COMMAND_IDS.showLanguageServerStatus,
        label: NUKE_PYTHON_COMMAND_LABELS.showLanguageServerStatus,
        category: NUKE_PYTHON_COMMAND_CATEGORY
    }
};

interface ActiveEditorInfo {
    readonly editorWidget: EditorWidget;
    readonly uri: URI;
    readonly document: EditorWidget['editor']['document'];
    readonly uriString: string;
    readonly filePath?: string;
}

type DescribeEditorResult = { ok: true; info: ActiveEditorInfo } | { ok: false; error: string };

@injectable()
export class NukePythonCommandContribution implements CommandContribution, MenuContribution, TabBarToolbarContribution {
    @inject(MessageService)
    protected readonly messageService: MessageService;

    @inject(QuickPickService)
    protected readonly quickPick: QuickPickService;

    @inject(QuickInputService)
    protected readonly quickInput: QuickInputService;

    @inject(EditorManager)
    protected readonly editorManager: EditorManager;

    @inject(WorkspaceService)
    protected readonly workspaceService: WorkspaceService;

    @inject(WorkspaceTrustService)
    protected readonly workspaceTrustService: WorkspaceTrustService;

    @inject(FileService)
    protected readonly fileService: FileService;

    @inject(NukeCoreService)
    protected readonly nukeCore: NukeCoreService;

    @inject(NukePythonFrontendService)
    protected readonly frontend: NukePythonFrontendService;

    @inject(NukePythonOutputController)
    protected readonly outputController: NukePythonOutputController;

    @inject(NukePythonPreferences)
    protected readonly preferences: NukePythonPreferences;

    @inject(ProblemManager)
    protected readonly problemManager: ProblemManager;

    @inject(TerminalService)
    protected readonly terminalService: TerminalService;

    @inject(EnvironmentActionsHelper)
    protected readonly environmentActions: EnvironmentActionsHelper;

    @inject(NukePythonLanguageServerController)
    protected readonly languageServerController!: NukePythonLanguageServerController;

    protected subscribed = false;
    protected readonly subscriptions: { dispose(): void }[] = [];
    protected readonly activeWork = new Map<string, PythonToolKind>();
    protected readonly replIds = new Map<string, string>();
    protected lastActiveId: string | undefined;
    protected lastTestTargets: string[] = [];
    protected lastTestWorkspaceRoot: string | undefined;
    protected replCounter = 0;

    registerCommands(commands: CommandRegistry): void {
        this.ensureSubscribed();
        commands.registerCommand(NUKE_PYTHON_COMMANDS.runFile, { execute: () => this.runActiveFile() });
        commands.registerCommand(NUKE_PYTHON_COMMANDS.runSelection, { execute: () => this.runSelection() });
        commands.registerCommand(NUKE_PYTHON_COMMANDS.openTerminal, { execute: () => this.openTerminal() });
        commands.registerCommand(NUKE_PYTHON_COMMANDS.startRepl, { execute: () => this.startReplCommand() });
        commands.registerCommand(NUKE_PYTHON_COMMANDS.stop, { execute: () => this.stopActive() });
        commands.registerCommand(NUKE_PYTHON_COMMANDS.stopAll, { execute: () => this.stopAll() });
        commands.registerCommand(NUKE_PYTHON_COMMANDS.formatDocument, { execute: () => this.formatDocument() });
        commands.registerCommand(NUKE_PYTHON_COMMANDS.lintDocument, { execute: () => this.lintDocument() });
        commands.registerCommand(NUKE_PYTHON_COMMANDS.discoverTests, { execute: () => this.discoverTests() });
        commands.registerCommand(NUKE_PYTHON_COMMANDS.runTests, { execute: () => this.runTests() });
        commands.registerCommand(NUKE_PYTHON_COMMANDS.startLanguageServer, { execute: () => this.startLanguageServer() });
        commands.registerCommand(NUKE_PYTHON_COMMANDS.stopLanguageServer, { execute: () => this.stopLanguageServer() });
        commands.registerCommand(NUKE_PYTHON_COMMANDS.showLanguageServerStatus, {
            execute: () => this.showLanguageServerStatus()
        });
    }

    registerMenus(menus: MenuModelRegistry): void {
        const pythonMenu = [...NukeMenus.TOOLS, '8_python'];
        menus.registerSubmenu(pythonMenu, 'Python');
        const entries: { command: Command; order: string; when?: string }[] = [
            { command: NUKE_PYTHON_COMMANDS.runFile, order: 'a' },
            { command: NUKE_PYTHON_COMMANDS.runSelection, order: 'b' },
            { command: NUKE_PYTHON_COMMANDS.startRepl, order: 'c' },
            { command: NUKE_PYTHON_COMMANDS.openTerminal, order: 'd' },
            { command: NUKE_PYTHON_COMMANDS.stop, order: 'e' },
            { command: NUKE_PYTHON_COMMANDS.stopAll, order: 'f' },
            { command: NUKE_PYTHON_COMMANDS.formatDocument, order: 'g' },
            { command: NUKE_PYTHON_COMMANDS.lintDocument, order: 'h' },
            { command: NUKE_PYTHON_COMMANDS.discoverTests, order: 'i' },
            { command: NUKE_PYTHON_COMMANDS.runTests, order: 'j' },
            { command: NUKE_PYTHON_COMMANDS.startLanguageServer, order: 'k', when: TOOLS_MENU_ACTIVE_WHEN },
            { command: NUKE_PYTHON_COMMANDS.stopLanguageServer, order: 'l', when: TOOLS_MENU_ACTIVE_WHEN },
            { command: NUKE_PYTHON_COMMANDS.showLanguageServerStatus, order: 'm', when: TOOLS_MENU_ACTIVE_WHEN }
        ];
        for (const entry of entries) {
            menus.registerMenuAction(pythonMenu, {
                commandId: entry.command.id,
                label: entry.command.label,
                order: entry.order,
                ...(entry.when ? { when: entry.when } : {})
            });
        }
        const editorMenu = [...EDITOR_CONTEXT_MENU, 'nuke_python'];
        const editorEntries: { command: Command; order: string }[] = [
            { command: NUKE_PYTHON_COMMANDS.runFile, order: 'a' },
            { command: NUKE_PYTHON_COMMANDS.runSelection, order: 'b' },
            { command: NUKE_PYTHON_COMMANDS.formatDocument, order: 'c' },
            { command: NUKE_PYTHON_COMMANDS.lintDocument, order: 'd' },
            { command: NUKE_PYTHON_COMMANDS.startRepl, order: 'e' },
            { command: NUKE_PYTHON_COMMANDS.stop, order: 'f' },
            { command: NUKE_PYTHON_COMMANDS.startLanguageServer, order: 'g' },
            { command: NUKE_PYTHON_COMMANDS.stopLanguageServer, order: 'h' },
            { command: NUKE_PYTHON_COMMANDS.showLanguageServerStatus, order: 'i' }
        ];
        for (const entry of editorEntries) {
            menus.registerMenuAction(editorMenu, {
                commandId: entry.command.id,
                label: entry.command.label,
                order: entry.order,
                when: EDITOR_MENU_WHEN
            });
        }
    }

    registerToolbarItems(registry: TabBarToolbarRegistry): void {
        registry.registerItem({
            id: `${NUKE_PYTHON_COMMANDS.runFile.id}.toolbar`,
            command: NUKE_PYTHON_COMMANDS.runFile.id,
            tooltip: NUKE_PYTHON_COMMANDS.runFile.label,
            icon: '$(play)',
            priority: 100,
            group: 'nuke-python',
            when: EDITOR_TOOLBAR_WHEN
        });
        registry.registerItem({
            id: `${NUKE_PYTHON_COMMANDS.runSelection.id}.toolbar`,
            command: NUKE_PYTHON_COMMANDS.runSelection.id,
            tooltip: NUKE_PYTHON_COMMANDS.runSelection.label,
            icon: '$(debug-start)',
            priority: 99,
            group: 'nuke-python',
            when: EDITOR_TOOLBAR_WHEN
        });
        registry.registerItem({
            id: `${NUKE_PYTHON_COMMANDS.formatDocument.id}.toolbar`,
            command: NUKE_PYTHON_COMMANDS.formatDocument.id,
            tooltip: NUKE_PYTHON_COMMANDS.formatDocument.label,
            icon: '$(list-flat)',
            priority: 98,
            group: 'nuke-python',
            when: EDITOR_TOOLBAR_WHEN
        });
        registry.registerItem({
            id: `${NUKE_PYTHON_COMMANDS.stop.id}.toolbar`,
            command: NUKE_PYTHON_COMMANDS.stop.id,
            tooltip: NUKE_PYTHON_COMMANDS.stop.label,
            icon: '$(debug-stop)',
            priority: 97,
            group: 'nuke-python',
            when: EDITOR_TOOLBAR_WHEN
        });
        registry.registerItem({
            id: `${NUKE_PYTHON_COMMANDS.showLanguageServerStatus.id}.toolbar`,
            command: NUKE_PYTHON_COMMANDS.showLanguageServerStatus.id,
            tooltip: NUKE_PYTHON_COMMANDS.showLanguageServerStatus.label,
            icon: '$(pulse)',
            priority: 96,
            group: 'nuke-python',
            when: EDITOR_TOOLBAR_WHEN
        });
    }

    protected ensureSubscribed(): void {
        if (this.subscribed) {
            return;
        }
        this.subscribed = true;
        try {
            const frontend = this.frontend as unknown as {
                onOutput?: (listener: (event: PythonOutputEvent) => void) => { dispose(): void };
                onExit?: (listener: (event: PythonExitEvent) => void) => { dispose(): void };
            };
            if (frontend && typeof frontend.onOutput === 'function') {
                const disposable = frontend.onOutput((event) => this.handleBackendOutput(event));
                if (disposable && typeof disposable.dispose === 'function') {
                    this.subscriptions.push(disposable);
                }
            }
            if (frontend && typeof frontend.onExit === 'function') {
                const disposable = frontend.onExit((event) => this.handleBackendExit(event));
                if (disposable && typeof disposable.dispose === 'function') {
                    this.subscriptions.push(disposable);
                }
            }
        } catch {
            // Event subscription is best-effort; command flows still work.
        }
    }

    protected handleBackendOutput(event: PythonOutputEvent): void {
        try {
            this.outputController.handleOutput(event);
        } catch {
            // Output failures must never break command execution.
        }
        if (event && typeof event.id === 'string' && event.id.length > 0) {
            this.activeWork.set(event.id, event.kind);
            this.lastActiveId = event.id;
        }
    }

    protected handleBackendExit(event: PythonExitEvent): void {
        try {
            this.outputController.handleExit(event);
        } catch {
            // Output failures must never break command execution.
        }
        if (!event) {
            return;
        }
        this.forgetActive(event.id);
    }

    protected forgetActive(id: string | undefined): void {
        if (!id) {
            return;
        }
        this.activeWork.delete(id);
        for (const [key, value] of [...this.replIds.entries()]) {
            if (value === id) {
                this.replIds.delete(key);
            }
        }
        if (this.lastActiveId === id) {
            const remaining = [...this.activeWork.keys()];
            this.lastActiveId = remaining.length > 0 ? remaining[remaining.length - 1] : undefined;
        }
    }

    protected clearActiveTracking(): void {
        this.activeWork.clear();
        this.replIds.clear();
        this.lastActiveId = undefined;
    }

    protected getActiveEditor(): EditorWidget | undefined {
        return this.editorManager.currentEditor ?? this.editorManager.activeEditor;
    }

    protected describeEditor(editorWidget: EditorWidget | undefined): DescribeEditorResult {
        if (!editorWidget) {
            return { ok: false, error: 'Open a Python file first.' };
        }
        const editor = editorWidget.editor;
        const uri = editor.uri;
        const uriString = uri.toString();
        const document = editor.document;
        const languageId = (document as { languageId?: string }).languageId;
        if (uriString.toLowerCase().startsWith('vscode-notebook-cell:')) {
            return { ok: false, error: 'Notebook cells are handled by Nuke Notebook, not Nuke Python.' };
        }
        if (!isPythonDocument(uriString, languageId)) {
            return { ok: false, error: 'The active editor is not a Python document.' };
        }
        const info: {
            editorWidget: EditorWidget;
            uri: URI;
            document: EditorWidget['editor']['document'];
            uriString: string;
            filePath?: string;
        } = { editorWidget, uri, document, uriString };
        if (uri.scheme === 'file') {
            try {
                info.filePath = FileUri.fsPath(uri);
            } catch {
                info.filePath = undefined;
            }
        }
        return { ok: true, info };
    }

    protected isDirty(editorWidget: EditorWidget): boolean {
        try {
            const saveable = editorWidget.saveable;
            if (saveable && typeof saveable.dirty === 'boolean') {
                return saveable.dirty;
            }
        } catch {
            // Fall back to the document dirty flag.
        }
        return Boolean((editorWidget.editor.document as { dirty?: boolean }).dirty);
    }

    protected async saveEditor(editorWidget: EditorWidget): Promise<boolean> {
        try {
            const saveable = editorWidget.saveable;
            if (saveable && typeof saveable.save === 'function') {
                await saveable.save();
                return !this.isDirty(editorWidget);
            }
            const document = editorWidget.editor.document as { save?: () => Promise<void> | void };
            if (typeof document.save === 'function') {
                await document.save();
                return !this.isDirty(editorWidget);
            }
        } catch {
            return false;
        }
        return !this.isDirty(editorWidget);
    }

    protected async fileExistsOnDisk(uri: URI): Promise<boolean> {
        if (uri.scheme !== 'file') {
            return false;
        }
        try {
            const stat = await this.fileService.resolve(uri);
            return Boolean(stat && stat.isFile);
        } catch {
            return false;
        }
    }

    protected async getWorkspaceRoots(): Promise<string[]> {
        let roots: unknown[] = [];
        try {
            const candidate = this.workspaceService?.roots;
            const resolved = candidate && typeof (candidate as PromiseLike<unknown>).then === 'function' ? await candidate : candidate;
            if (Array.isArray(resolved)) {
                roots = resolved;
            }
        } catch {
            roots = [];
        }
        if (roots.length === 0) {
            try {
                const syncRoots = this.workspaceService?.tryGetRoots?.();
                if (Array.isArray(syncRoots)) {
                    roots = syncRoots;
                }
            } catch {
                roots = [];
            }
        }
        const result: string[] = [];
        for (const entry of roots) {
            try {
                const resource = (entry as { resource?: { path?: { fsPath?: () => string } } }).resource;
                const fsPath = resource?.path?.fsPath?.();
                if (fsPath) {
                    result.push(fsPath);
                }
            } catch {
                // Skip malformed root entries.
            }
        }
        return result;
    }

    protected async ensureTrusted(purpose = 'Python execution'): Promise<boolean> {
        const message = `${purpose} requires a trusted workspace.`;
        try {
            if (!this.workspaceTrustService || typeof this.workspaceTrustService.getWorkspaceTrust !== 'function') {
                await this.messageService.error(message);
                return false;
            }
            const trusted = await this.workspaceTrustService.getWorkspaceTrust();
            if (trusted !== true) {
                await this.messageService.error(message);
                return false;
            }
            return true;
        } catch {
            await this.messageService.error(message);
            return false;
        }
    }

    protected async resolveActiveTarget(): Promise<PythonTargetRef | undefined> {
        try {
            const listed = await this.nukeCore.listPythonTargets({ searchWorkspace: true });
            const selectedId = listed?.selectedTargetId;
            if (!selectedId) {
                await this.messageService.error(
                    'No Python environment is selected. Choose Environment with Nuke: Switch Environment or Settings → Nuke Utils.'
                );
                return undefined;
            }
            const listedTarget = Array.isArray(listed.targets) ? listed.targets.find((target) => target.id === selectedId) : undefined;
            if (!listedTarget) {
                await this.messageService.error(
                    'Selected Python environment is unavailable. Choose Environment with Nuke: Switch Environment and try again.'
                );
                return undefined;
            }
            const resolved = await this.nukeCore.resolvePythonTarget(selectedId);
            if (!resolved || !resolved.target || resolved.error) {
                const message =
                    resolved?.error === 'staleTarget'
                        ? 'Selected Python environment changed. Choose Environment with Nuke: Switch Environment and try again.'
                        : 'Selected Python environment is unavailable. Choose Environment with Nuke: Switch Environment and try again.';
                await this.messageService.error(message);
                return undefined;
            }
            if (resolved.target.id !== selectedId) {
                await this.messageService.error(
                    'Selected Python environment changed. Choose Environment with Nuke: Switch Environment and try again.'
                );
                return undefined;
            }
            return resolved.target;
        } catch {
            await this.messageService.error('Could not resolve the selected Python environment. Choose Environment and try again.');
            return undefined;
        }
    }

    protected errorMessage(error: unknown, fallback: string): string {
        if (error instanceof Error && error.message) {
            const compact = error.message.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
            return compact.length > 300 ? `${compact.slice(0, 297)}...` : compact || fallback;
        }
        return fallback;
    }

    protected async promptDirtyChoice(hasSavedFile: boolean): Promise<DirtyPromptChoice> {
        const items: QuickPickValue<DirtyPromptChoice>[] = [
            { label: 'Save and Run', value: 'save' },
            ...(hasSavedFile ? [{ label: 'Run Saved Version', value: 'saved' as const }] : []),
            { label: 'Cancel', value: 'cancel' }
        ];
        try {
            const picked = await this.quickPick.show<QuickPickValue<DirtyPromptChoice>>(items, {
                placeholder: 'The Python file has unsaved changes.'
            });
            return picked && picked.value ? picked.value : 'cancel';
        } catch {
            return 'cancel';
        }
    }

    protected async runActiveFile(): Promise<void> {
        this.ensureSubscribed();
        const described = this.describeEditor(this.getActiveEditor());
        if (!described.ok) {
            await this.messageService.error(described.error);
            return;
        }
        const { info } = described;
        if (!info.filePath || info.uri.scheme !== 'file') {
            await this.messageService.error('Save the file as a .py file before running.');
            return;
        }
        if (!(await this.ensureTrusted())) {
            return;
        }
        const initialTarget = await this.resolveActiveTarget();
        if (!initialTarget) {
            return;
        }
        const dirty = this.isDirty(info.editorWidget);
        const existsBefore = await this.fileExistsOnDisk(info.uri);
        if (dirty) {
            const choice = await this.promptDirtyChoice(existsBefore);
            if (choice === 'cancel') {
                return;
            }
            if (choice === 'save') {
                const saved = await this.saveEditor(info.editorWidget);
                if (!saved) {
                    await this.messageService.error('Could not save the Python file.');
                    return;
                }
            }
        }
        const target = await this.resolveActiveTarget();
        if (!target) {
            return;
        }
        const existsAfter = await this.fileExistsOnDisk(info.uri);
        if (!existsAfter) {
            await this.messageService.error('The saved Python file is unavailable.');
            return;
        }
        const roots = await this.getWorkspaceRoots();
        const request = buildFileRunRequest({
            target,
            scriptPath: info.filePath,
            roots,
            configuredArgs: this.preferences ? this.preferences['nuke.python.arguments'] : undefined
        });
        const interpreter = target.displayPath ? `${target.displayName} (${target.displayPath})` : target.displayName;
        const argsText = request.args.length > 0 ? ` | args: ${request.args.join(' ')}` : '';
        this.outputController.appendSystemLine(`Running ${info.filePath} | Python: ${interpreter} | cwd: ${request.cwd}${argsText}`);
        this.outputController.reveal();
        try {
            const result = await this.frontend.runFile(request);
            if (!result || !result.ok) {
                await this.messageService.error(result?.error?.message ?? 'Python file could not be started.');
                return;
            }
            if (result.runId) {
                this.activeWork.set(result.runId, 'file');
                this.lastActiveId = result.runId;
            }
        } catch (error) {
            await this.messageService.error(this.errorMessage(error, 'Python file could not be started.'));
        }
    }

    protected async runSelection(): Promise<void> {
        this.ensureSubscribed();
        const described = this.describeEditor(this.getActiveEditor());
        if (!described.ok) {
            await this.messageService.error(described.error);
            return;
        }
        const { info } = described;
        if (!(await this.ensureTrusted())) {
            return;
        }
        const target = await this.resolveActiveTarget();
        if (!target) {
            return;
        }
        const editor = info.editorWidget.editor;
        const source = extractSelectionSource(
            {
                getText: (range) => info.document.getText(range as never),
                getLineContent: (lineNumber) => info.document.getLineContent(lineNumber)
            },
            editor.selection
                ? {
                      start: { line: editor.selection.start.line, character: editor.selection.start.character },
                      end: { line: editor.selection.end.line, character: editor.selection.end.character }
                  }
                : undefined
        );
        if (typeof source !== 'string' || source.trim().length === 0) {
            await this.messageService.warn('Select Python code or place the cursor on a line to run.');
            return;
        }
        const roots = await this.getWorkspaceRoots();
        const filePath = info.filePath;
        if (!filePath && roots.length === 0) {
            await this.messageService.error('Open a workspace folder or save the Python file before running a selection.');
            return;
        }
        const workspaceRoot = filePath ? findContainingRoot(filePath, roots) : roots[0];
        const cwd = filePath ? pathDirname(filePath) : roots[0];
        const key = [target.id, target.revision, workspaceRoot ?? cwd].join('\u0000');
        let replId = this.replIds.get(key);
        if (!replId) {
            replId = await this.ensureRepl(key, target, cwd, workspaceRoot);
            if (!replId) {
                return;
            }
        }
        let result = await this.executeSelection(replId, source);
        if (!result.ok && (result.error?.code === 'notFound' || result.error?.code === 'transportLost')) {
            this.forgetActive(replId);
            const restarted = await this.ensureRepl(key, target, cwd, workspaceRoot);
            if (!restarted) {
                return;
            }
            replId = restarted;
            result = await this.executeSelection(replId, source);
        }
        if (!result.ok) {
            await this.messageService.error(result.error?.message ?? 'Python selection failed.');
        }
    }

    protected async ensureRepl(
        key: string,
        target: PythonTargetRef,
        cwd: string,
        workspaceRoot: string | undefined
    ): Promise<string | undefined> {
        const request: PythonReplStartRequest = {
            targetId: target.id,
            targetRevision: target.revision,
            replId: this.nextReplId(),
            cwd
        };
        if (workspaceRoot) {
            request.workspaceRoot = workspaceRoot;
        }
        try {
            const result: PythonReplStartResult = await this.frontend.startRepl(request);
            if (!result || !result.ok || !result.replId) {
                await this.messageService.error(result?.error?.message ?? 'Python REPL could not be started.');
                return undefined;
            }
            this.replIds.set(key, result.replId);
            this.activeWork.set(result.replId, 'repl');
            this.lastActiveId = result.replId;
            return result.replId;
        } catch (error) {
            await this.messageService.error(this.errorMessage(error, 'Python REPL could not be started.'));
            return undefined;
        }
    }

    protected async executeSelection(replId: string, source: string): Promise<PythonReplExecuteResult> {
        try {
            return await this.frontend.executeRepl({ replId, source });
        } catch (error) {
            return {
                ok: false,
                error: { code: 'failed', message: this.errorMessage(error, 'Python selection failed.') }
            };
        }
    }

    protected async startReplCommand(): Promise<void> {
        this.ensureSubscribed();
        if (!(await this.ensureTrusted())) {
            return;
        }
        const target = await this.resolveActiveTarget();
        if (!target) {
            return;
        }
        const roots = await this.getWorkspaceRoots();
        let filePath: string | undefined;
        const described = this.describeEditor(this.getActiveEditor());
        if (described.ok && described.info.filePath) {
            filePath = described.info.filePath;
        }
        const workspaceRoot = filePath ? findContainingRoot(filePath, roots) : roots[0];
        const cwd = filePath ? pathDirname(filePath) : roots[0];
        if (!cwd) {
            await this.messageService.error('Open a workspace folder or a Python file before starting a Python REPL.');
            return;
        }
        const key = [target.id, target.revision, workspaceRoot ?? cwd].join('\u0000');
        const existing = this.replIds.get(key);
        const replId = existing ?? this.nextReplId();
        const request: PythonReplStartRequest = {
            targetId: target.id,
            targetRevision: target.revision,
            replId,
            cwd
        };
        if (workspaceRoot) {
            request.workspaceRoot = workspaceRoot;
        }
        try {
            const result = await this.frontend.startRepl(request);
            if (!result || !result.ok || !result.replId) {
                await this.messageService.error(result?.error?.message ?? 'Python REPL could not be started.');
                return;
            }
            this.replIds.set(key, result.replId);
            this.activeWork.set(result.replId, 'repl');
            this.lastActiveId = result.replId;
            const interpreter = target.displayPath ? `${target.displayName} (${target.displayPath})` : target.displayName;
            this.outputController.appendSystemLine(`Python REPL started | Python: ${interpreter} | cwd: ${cwd}`);
            this.outputController.reveal();
        } catch (error) {
            await this.messageService.error(this.errorMessage(error, 'Python REPL could not be started.'));
        }
    }

    protected async stopActive(): Promise<void> {
        const id = this.lastActiveId && this.activeWork.has(this.lastActiveId) ? this.lastActiveId : undefined;
        try {
            const result = await this.frontend.stop(id ? { id } : {});
            this.applyStopResult(result, id === undefined);
            if (result && result.stopped && result.stopped.length > 0) {
                await this.messageService.info(`Stopped ${result.stopped.length} Python process(es).`);
            } else if (!id) {
                await this.messageService.info('No Python processes are running.');
            }
        } catch (error) {
            await this.messageService.error(this.errorMessage(error, 'Could not stop Python process.'));
        }
    }

    protected async stopAll(): Promise<void> {
        try {
            const result = await this.frontend.stop({});
            this.applyStopResult(result, true);
            if (result && result.stopped && result.stopped.length > 0) {
                await this.messageService.info(`Stopped ${result.stopped.length} Python process(es).`);
            } else {
                await this.messageService.info('No Python processes are running.');
            }
        } catch (error) {
            await this.messageService.error(this.errorMessage(error, 'Could not stop Python processes.'));
        }
    }

    protected applyStopResult(result: PythonStopResult | undefined, all: boolean): void {
        if (all) {
            this.clearActiveTracking();
            return;
        }
        if (result && Array.isArray(result.stopped)) {
            for (const id of result.stopped) {
                this.forgetActive(id);
            }
        }
    }

    protected async formatDocument(): Promise<void> {
        this.ensureSubscribed();
        const described = this.describeEditor(this.getActiveEditor());
        if (!described.ok) {
            await this.messageService.error(described.error);
            return;
        }
        const { info } = described;
        const target = await this.resolveActiveTarget();
        if (!target) {
            return;
        }
        const source = info.document.getText();
        const version = info.document.version;
        const roots = await this.getWorkspaceRoots();
        const cwd = info.filePath ? (findContainingRoot(info.filePath, roots) ?? pathDirname(info.filePath)) : roots[0];
        const request = {
            targetId: target.id,
            targetRevision: target.revision,
            source,
            ...(info.filePath ? { filePath: info.filePath } : {}),
            ...(cwd ? { cwd } : {})
        };
        try {
            const result = await this.frontend.formatSource(request);
            if (!result || !result.ok) {
                await this.messageService.warn(result?.error ?? 'Ruff could not format this Python document.');
                return;
            }
            if (!result.changed || typeof result.source !== 'string') {
                return;
            }
            if (!this.isDocumentCurrent(info, version)) {
                await this.messageService.warn('The Python document changed before formatting could be applied.');
                return;
            }
            const document = info.document;
            const end =
                typeof document.positionAt === 'function'
                    ? document.positionAt(source.length)
                    : { line: Math.max(0, document.lineCount - 1), character: 0 };
            const range = {
                start: { line: 0, character: 0 },
                end: { line: end.line, character: end.character }
            };
            const editor = info.editorWidget.editor;
            const formatted = result.source;
            if (typeof editor.replaceText === 'function') {
                const applied = await editor.replaceText({
                    source: 'Nuke Python: Format',
                    replaceOperations: [{ range, text: formatted }]
                });
                if (applied === false) {
                    await this.messageService.warn('Could not apply Ruff formatting to the Python document.');
                }
            } else {
                editor.executeEdits([{ range, newText: formatted }] as never);
            }
        } catch (error) {
            await this.messageService.warn(this.errorMessage(error, 'Ruff could not format this Python document.'));
        }
    }

    protected async lintDocument(): Promise<void> {
        this.ensureSubscribed();
        const described = this.describeEditor(this.getActiveEditor());
        if (!described.ok) {
            await this.messageService.error(described.error);
            return;
        }
        const { info } = described;
        const target = await this.resolveActiveTarget();
        if (!target) {
            return;
        }
        const source = info.document.getText();
        const version = info.document.version;
        const roots = await this.getWorkspaceRoots();
        const cwd = info.filePath ? (findContainingRoot(info.filePath, roots) ?? pathDirname(info.filePath)) : roots[0];
        const request: PythonLintRequest = {
            targetId: target.id,
            targetRevision: target.revision,
            source,
            ...(info.filePath ? { filePath: info.filePath } : {}),
            ...(cwd ? { cwd } : {})
        };
        try {
            const result = await this.frontend.lintSource(request);
            if (!result || !result.ok) {
                await this.messageService.warn(result?.error ?? 'Ruff could not lint this Python document.');
                return;
            }
            if (!this.isDocumentCurrent(info, version)) {
                return;
            }
            const diagnostics = mapLintDiagnosticsToProblems(result.diagnostics);
            this.problemManager.setMarkers(info.uri, RUFF_MARKER_OWNER, diagnostics as never);
        } catch (error) {
            await this.messageService.warn(this.errorMessage(error, 'Ruff could not lint this Python document.'));
        }
    }

    protected isDocumentCurrent(info: ActiveEditorInfo, version: number): boolean {
        try {
            const current = this.getActiveEditor();
            if (!current || current !== info.editorWidget) {
                return false;
            }
            if (current.editor.uri.toString() !== info.uriString) {
                return false;
            }
            if (current.editor.document.version !== version) {
                return false;
            }
            return true;
        } catch {
            return false;
        }
    }

    protected async discoverTests(): Promise<void> {
        await this.runTestCommand('discover');
    }

    protected async runTests(): Promise<void> {
        await this.runTestCommand('run');
    }

    protected async runTestCommand(mode: 'discover' | 'run'): Promise<void> {
        this.ensureSubscribed();
        const roots = await this.getWorkspaceRoots();
        if (roots.length === 0) {
            await this.messageService.error(
                mode === 'discover'
                    ? 'Open a workspace folder before discovering Python tests.'
                    : 'Open a workspace folder before running Python tests.'
            );
            return;
        }
        let workspaceRoot = roots[0];
        let activeTarget: string | undefined;
        const described = this.describeEditor(this.getActiveEditor());
        if (described.ok && described.info.filePath) {
            const containing = findContainingRoot(described.info.filePath, roots);
            if (containing) {
                workspaceRoot = containing;
                if (isTestFilePath(described.info.filePath)) {
                    const relative = relativePathForTarget(workspaceRoot, described.info.filePath);
                    if (relative) {
                        activeTarget = relative;
                    }
                }
            }
        }
        let targets: string[] = [];
        if (activeTarget) {
            targets = [activeTarget];
        } else if (mode === 'run' && this.lastTestWorkspaceRoot === workspaceRoot && this.lastTestTargets.length > 0) {
            targets = this.lastTestTargets.slice();
        } else {
            let input: string | undefined;
            try {
                input = await this.quickInput.input({
                    prompt: 'Enter a test file or directory relative to the workspace root:',
                    placeHolder: 'tests/test_example.py'
                });
            } catch {
                return;
            }
            if (input === undefined) {
                return;
            }
            const validated = validatePytestInputTarget(input);
            if (!validated.ok) {
                await this.messageService.error(validated.error);
                return;
            }
            targets = [validated.target];
        }
        const target = await this.resolveActiveTarget();
        if (!target) {
            return;
        }
        const request = {
            targetId: target.id,
            targetRevision: target.revision,
            workspaceRoot,
            cwd: workspaceRoot,
            targets
        };
        const interpreter = target.displayPath ? `${target.displayName} (${target.displayPath})` : target.displayName;
        this.outputController.appendSystemLine(
            `${mode === 'discover' ? 'Discovering' : 'Running'} Python tests | Python: ${interpreter} | root: ${workspaceRoot}`
        );
        try {
            if (mode === 'discover') {
                const result = await this.frontend.discoverTests(request);
                this.outputController.appendSystemLine(formatPytestDiscoverySummary(result));
                this.outputController.reveal();
                if (!result || !result.ok) {
                    await this.messageService.error(result?.error ?? 'Python test discovery failed.');
                    return;
                }
                this.lastTestTargets = targets.slice();
                this.lastTestWorkspaceRoot = workspaceRoot;
                if (result.tests.length === 0) {
                    await this.messageService.info('No Python tests were collected.');
                }
            } else {
                const result = await this.frontend.runTests(request);
                this.outputController.appendSystemLine(formatPytestRunSummary(result));
                this.outputController.reveal();
                if (!result || !result.ok) {
                    await this.messageService.error(result?.error ?? 'Python tests failed to run.');
                }
            }
        } catch (error) {
            await this.messageService.error(
                this.errorMessage(error, mode === 'discover' ? 'Python test discovery failed.' : 'Python tests failed to run.')
            );
        }
    }

    protected async startLanguageServer(): Promise<void> {
        this.ensureSubscribed();
        const described = this.describeEditor(this.getActiveEditor());
        if (!described.ok) {
            await this.messageService.error(described.error);
            return;
        }
        const { info } = described;
        if (info.uri.scheme !== 'file' || !info.filePath) {
            await this.messageService.error('Save the Python file as a .py file before starting the language server.');
            return;
        }
        if (!(await this.fileExistsOnDisk(info.uri))) {
            await this.messageService.error('The saved Python file is unavailable.');
            return;
        }
        if (!(await this.ensureTrusted('The Python language server'))) {
            return;
        }
        let profile;
        try {
            profile = await this.frontend.getProfileInfo();
        } catch {
            profile = undefined;
        }
        if (!profile?.nukeToolsActive) {
            await this.messageService.error('The Python language server requires the Nuke Python action-owner profile (bridge or native).');
            return;
        }
        const target = await this.resolveActiveTarget();
        if (!target) {
            return;
        }
        const roots = await this.getWorkspaceRoots();
        const workspaceRoot = findContainingRoot(info.filePath, roots);
        if (!workspaceRoot) {
            await this.messageService.error('Open a workspace folder containing the Python file before starting the language server.');
            return;
        }
        if (!this.languageServerController) {
            await this.messageService.error('Python language server is unavailable.');
            return;
        }
        try {
            const result = await this.languageServerController.start({
                targetId: target.id,
                targetRevision: target.revision,
                workspaceRoot,
                activeUri: info.uriString
            });
            if (!result || !result.ok) {
                await this.messageService.error(result?.error?.message ?? 'Python language server could not be started.');
                return;
            }
            const server = result.session?.serverName ? ` (${result.session.serverName})` : '';
            await this.messageService.info(`Python language server started${server}.`);
        } catch (error) {
            await this.messageService.error(this.errorMessage(error, 'Python language server could not be started.'));
        }
    }

    protected async stopLanguageServer(): Promise<void> {
        if (!this.languageServerController) {
            await this.messageService.info('Python language server is not running.');
            return;
        }
        try {
            const result = await this.languageServerController.stop();
            if (result?.error?.message) {
                await this.messageService.error(result.error.message);
                return;
            }
            if (result?.stopped) {
                await this.messageService.info('Python language server stopped.');
            } else {
                await this.messageService.info('Python language server is not running.');
            }
        } catch (error) {
            await this.messageService.error(this.errorMessage(error, 'Python language server could not be stopped.'));
        }
    }

    protected async showLanguageServerStatus(): Promise<void> {
        if (!this.languageServerController) {
            await this.messageService.error('Python language server is unavailable.');
            return;
        }
        try {
            const result = await this.languageServerController.getStatus();
            if (!result || !result.status) {
                await this.messageService.error(result?.error?.message ?? 'Could not read Python language server status.');
                return;
            }
            if (!result.ok && result.error) {
                await this.messageService.error(result.error.message);
                return;
            }
            const status = result.status;
            const parts: string[] = [status.state];
            if (status.serverName) {
                parts.push(`${status.serverName}${status.serverVersion ? ` ${status.serverVersion}` : ''}`);
            }
            if (typeof status.openDocuments === 'number') {
                parts.push(`${status.openDocuments} open document(s)`);
            }
            if (status.lastError) {
                parts.push(status.lastError);
            }
            await this.messageService.info(`Python language server: ${parts.join(' | ')}`);
        } catch (error) {
            await this.messageService.error(this.errorMessage(error, 'Could not read Python language server status.'));
        }
    }

    protected async openTerminal(): Promise<void> {
        const target = await this.resolveActiveTarget();
        if (!target) {
            return;
        }
        try {
            const environments = await this.nukeCore.listEnvironments(true);
            const selected = await this.nukeCore.getSelectedEnvironment();
            const activeCommand = await this.nukeCore.getPythonCommand();
            const environment = matchEnvironmentForTarget(environments, selected, activeCommand);
            if (!environment) {
                await this.messageService.error('No Python environment matches the selected Python target.');
                return;
            }
            if (environment.type === 'conda' && environment.envPath) {
                await this.environmentActions.openEnvTerminal(environment);
                return;
            }
            const roots = await this.getWorkspaceRoots();
            const options: { title: string; cwd?: string } = { title: `Python (${environment.name})` };
            if (roots.length > 0) {
                options.cwd = roots[0];
            }
            const terminal = await this.terminalService.newTerminal(options);
            await terminal.start();
            await this.terminalService.open(terminal, { mode: 'reveal' });
            const activation = environmentActivationCommand(environment, OS.type() === OS.Type.Windows);
            if (activation) {
                terminal.sendText(activation);
            }
        } catch (error) {
            await this.messageService.error(this.errorMessage(error, 'Could not open the Python terminal.'));
        }
    }

    protected nextReplId(): string {
        const globalCrypto = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
        if (globalCrypto && typeof globalCrypto.randomUUID === 'function') {
            try {
                return `repl-${globalCrypto.randomUUID()}`;
            } catch {
                // Fall through to the counter.
            }
        }
        this.replCounter += 1;
        return `repl-${Date.now()}-${this.replCounter}`;
    }
}

function pathDirname(filePath: string): string {
    const index = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
    if (index < 0) {
        return '.';
    }
    if (index === 0) {
        return filePath.slice(0, 1);
    }
    return filePath.slice(0, index);
}

function relativePathForTarget(workspaceRoot: string, filePath: string): string | undefined {
    const root = workspaceRoot.replace(/[\\/]+$/, '');
    const normalizedRoot = root.toLowerCase();
    const normalizedFile = filePath.toLowerCase();
    if (!normalizedFile.startsWith(`${normalizedRoot}/`) && !normalizedFile.startsWith(`${normalizedRoot}\\`)) {
        return undefined;
    }
    const relative = filePath.slice(root.length + 1).replace(/\\/g, '/');
    if (!relative || relative.startsWith('..') || relative.startsWith('-')) {
        return undefined;
    }
    return relative;
}
