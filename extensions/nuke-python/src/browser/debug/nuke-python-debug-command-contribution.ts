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
 * Debug Current Python File command.
 *
 * Starts a Nuke-owned `nuke-python` launch configuration with the selected
 * Core target id + revision and the current standalone Python file. Visible
 * editor actions are shown for Python editors.
 *
 * @module nuke-python/browser/debug
 */

import { inject, injectable } from '@theia/core/shared/inversify';
import { Command, CommandContribution, CommandRegistry, MenuContribution, MenuModelRegistry } from '@theia/core/lib/common';
import { ApplicationShell } from '@theia/core/lib/browser/shell/application-shell';
import { MessageService } from '@theia/core/lib/common/message-service';
import { FileUri } from '@theia/core/lib/common/file-uri';
import { EditorManager, EditorWidget, EDITOR_CONTEXT_MENU } from '@theia/editor/lib/browser';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { WorkspaceTrustService } from '@theia/workspace/lib/browser/workspace-trust-service';
import { DebugSessionManager } from '@theia/debug/lib/browser/debug-session-manager';
import { TabBarToolbarContribution, TabBarToolbarRegistry } from '@theia/core/lib/browser/shell/tab-bar-toolbar';
import { NukeCoreService } from 'nuke-core/lib/browser/services';
import type { PythonTargetRef } from 'nuke-core/lib/common/python-target-protocol';
import {
    EDITOR_MENU_WHEN,
    EDITOR_TOOLBAR_WHEN,
    findContainingRoot,
    isPythonDocument,
    NUKE_PYTHON_COMMAND_CATEGORY
} from '../commands/nuke-python-command-model';
import { resolveSelectedMainEditor } from '../nuke-python-editor-target';
import { NUKE_PYTHON_DEBUG_COMMAND_ID, NUKE_PYTHON_DEBUG_COMMAND_LABEL, NUKE_PYTHON_DEBUG_TYPE } from '../../common/nuke-python-debug';

export const NUKE_PYTHON_DEBUG_COMMAND: Command = {
    id: NUKE_PYTHON_DEBUG_COMMAND_ID,
    label: NUKE_PYTHON_DEBUG_COMMAND_LABEL,
    category: NUKE_PYTHON_COMMAND_CATEGORY
};

interface ActivePythonFile {
    readonly editorWidget: EditorWidget;
    readonly filePath: string;
}

@injectable()
export class NukePythonDebugCommandContribution implements CommandContribution, MenuContribution, TabBarToolbarContribution {
    @inject(EditorManager)
    protected readonly editorManager: EditorManager;

    @inject(ApplicationShell)
    protected readonly shell: ApplicationShell;

    @inject(MessageService)
    protected readonly messageService: MessageService;

    @inject(WorkspaceService)
    protected readonly workspaceService: WorkspaceService;

    @inject(WorkspaceTrustService)
    protected readonly workspaceTrustService: WorkspaceTrustService;

    @inject(DebugSessionManager)
    protected readonly debugSessionManager: DebugSessionManager;

    @inject(NukeCoreService)
    protected readonly nukeCore: NukeCoreService;

    registerCommands(commands: CommandRegistry): void {
        commands.registerCommand(NUKE_PYTHON_DEBUG_COMMAND, {
            execute: () => this.debugCurrentFile()
        });
    }

    registerMenus(menus: MenuModelRegistry): void {
        menus.registerMenuAction([...EDITOR_CONTEXT_MENU, 'nuke_python'], {
            commandId: NUKE_PYTHON_DEBUG_COMMAND.id,
            label: NUKE_PYTHON_DEBUG_COMMAND.label,
            order: 'g',
            when: EDITOR_MENU_WHEN
        });
    }

    registerToolbarItems(registry: TabBarToolbarRegistry): void {
        registry.registerItem({
            id: `${NUKE_PYTHON_DEBUG_COMMAND.id}.toolbar`,
            command: NUKE_PYTHON_DEBUG_COMMAND.id,
            tooltip: NUKE_PYTHON_DEBUG_COMMAND.label,
            icon: '$(debug-alt)',
            priority: 96,
            group: 'nuke-python',
            when: EDITOR_TOOLBAR_WHEN
        });
    }

    protected getActivePythonFile(): { ok: true; file: ActivePythonFile } | { ok: false; error: string } {
        const editorWidget = resolveSelectedMainEditor(this.shell, this.editorManager) as EditorWidget | undefined;
        if (!editorWidget) {
            return { ok: false, error: 'Open a Python file first.' };
        }
        const editor = editorWidget.editor;
        const uri = editor.uri;
        const uriString = uri.toString();
        const languageId = (editor.document as { languageId?: string }).languageId;
        if (uriString.toLowerCase().startsWith('vscode-notebook-cell:')) {
            return { ok: false, error: 'Debugging notebook cells is not supported by Nuke Python.' };
        }
        if (!isPythonDocument(uriString, languageId)) {
            return { ok: false, error: 'The active editor is not a Python document.' };
        }
        if (uri.scheme !== 'file') {
            return { ok: false, error: 'Save the file as a .py file before debugging.' };
        }
        try {
            return { ok: true, file: { editorWidget, filePath: FileUri.fsPath(uri) } };
        } catch {
            return { ok: false, error: 'The Python file path is unavailable for debugging.' };
        }
    }

    protected async ensureTrusted(): Promise<boolean> {
        try {
            if (!this.workspaceTrustService || typeof this.workspaceTrustService.getWorkspaceTrust !== 'function') {
                await this.messageService.error('Python debugging requires a trusted workspace.');
                return false;
            }
            if ((await this.workspaceTrustService.getWorkspaceTrust()) !== true) {
                await this.messageService.error('Python debugging requires a trusted workspace.');
                return false;
            }
            return true;
        } catch {
            await this.messageService.error('Python debugging requires a trusted workspace.');
            return false;
        }
    }

    protected async getWorkspaceRoots(): Promise<{ fsPath: string; uri: string }[]> {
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
        const result: { fsPath: string; uri: string }[] = [];
        for (const entry of roots) {
            try {
                const resource = (entry as { resource?: { path?: { fsPath?: () => string }; toString?: () => string } }).resource;
                const fsPath = resource?.path?.fsPath?.();
                const uri = resource?.toString?.();
                if (fsPath && uri) {
                    result.push({ fsPath, uri });
                }
            } catch {
                // Skip malformed roots.
            }
        }
        return result;
    }

    protected async resolveSelectedTarget(): Promise<PythonTargetRef | undefined> {
        try {
            const listed = await this.nukeCore.listPythonTargets({ searchWorkspace: true });
            const selectedId = listed?.selectedTargetId;
            if (!selectedId) {
                await this.messageService.error(
                    'No Python environment is selected. Choose Environment with Nuke: Switch Environment and try again.'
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
            if (!resolved || !resolved.target || resolved.error || resolved.target.id !== selectedId) {
                await this.messageService.error(
                    resolved?.error === 'staleTarget'
                        ? 'Selected Python environment changed. Choose Environment with Nuke: Switch Environment and try again.'
                        : 'Selected Python environment is unavailable. Choose Environment with Nuke: Switch Environment and try again.'
                );
                return undefined;
            }
            return resolved.target;
        } catch {
            await this.messageService.error('Could not resolve the selected Python environment. Choose Environment and try again.');
            return undefined;
        }
    }

    async debugCurrentFile(): Promise<void> {
        const described = this.getActivePythonFile();
        if (!described.ok) {
            await this.messageService.error(described.error);
            return;
        }
        if (!(await this.ensureTrusted())) {
            return;
        }
        const target = await this.resolveSelectedTarget();
        if (!target) {
            return;
        }
        const filePath = described.file.filePath;
        const roots = await this.getWorkspaceRoots();
        const root = roots.find((candidate) => findContainingRoot(filePath, [candidate.fsPath]) !== undefined) ?? roots[0];
        const cwd = root?.fsPath ?? pathDirectory(filePath);
        const name = `Debug ${pathBasename(filePath)}`;
        try {
            await this.debugSessionManager.start({
                name,
                ...(root ? { workspaceFolderUri: root.uri } : {}),
                configuration: {
                    type: NUKE_PYTHON_DEBUG_TYPE,
                    request: 'launch',
                    name,
                    program: filePath,
                    args: [],
                    cwd,
                    targetId: target.id,
                    targetRevision: target.revision,
                    justMyCode: true,
                    console: 'internalConsole'
                }
            });
        } catch (error) {
            const detail = error instanceof Error && error.message ? error.message : 'Unknown error.';
            await this.messageService.error(`Could not start Python debugging: ${detail}`);
        }
    }
}

function pathBasename(filePath: string): string {
    const index = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
    return index >= 0 ? filePath.slice(index + 1) : filePath;
}

function pathDirectory(filePath: string): string {
    const index = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
    if (index <= 0) {
        return filePath.startsWith('/') ? '/' : '.';
    }
    return filePath.slice(0, index);
}
