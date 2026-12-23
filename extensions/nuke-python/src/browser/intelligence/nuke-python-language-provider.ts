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
 * Target-aware Monaco language providers for standalone Python editors.
 *
 * Registers completion, hover and definition providers only when the active
 * plugin profile gives Nuke Python visible action ownership (bridge/native).
 * Providers resolve the selected Core target for every request, send the
 * unsaved editor source to the backend helper, and never expose interpreter
 * paths or mutate documents.
 *
 * @module nuke-python/browser/intelligence
 */

import * as monaco from '@theia/monaco-editor-core';
import { inject, injectable } from '@theia/core/shared/inversify';
import { Disposable, DisposableCollection } from '@theia/core/lib/common';
import { FileUri } from '@theia/core/lib/common/file-uri';
import URI from '@theia/core/lib/common/uri';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { NukeCoreService } from 'nuke-core/lib/browser/services';
import type { PythonTargetRef } from 'nuke-core/lib/common/python-target-protocol';
import { NukePythonFrontendService } from '../nuke-python-frontend-service';
import type { PythonIntelligenceRequest } from '../../common/nuke-python-intelligence';
import { NukePythonLanguageServerState } from './nuke-python-language-server-state';

const PYTHON_LANGUAGE_ID = 'python';

function mapCompletionKind(kind: string | undefined): number {
    switch ((kind ?? '').trim().toLowerCase()) {
        case 'function':
            return monaco.languages.CompletionItemKind.Function;
        case 'class':
            return monaco.languages.CompletionItemKind.Class;
        case 'module':
            return monaco.languages.CompletionItemKind.Module;
        case 'property':
            return monaco.languages.CompletionItemKind.Property;
        case 'method':
            return monaco.languages.CompletionItemKind.Method;
        case 'param':
        case 'instance':
            return monaco.languages.CompletionItemKind.Variable;
        case 'keyword':
            return monaco.languages.CompletionItemKind.Keyword;
        case 'statement':
            return monaco.languages.CompletionItemKind.Snippet;
        default:
            return monaco.languages.CompletionItemKind.Text;
    }
}

@injectable()
export class NukePythonLanguageProvider implements Disposable {
    @inject(NukePythonFrontendService)
    protected readonly frontend: NukePythonFrontendService;

    @inject(WorkspaceService)
    protected readonly workspaceService: WorkspaceService;

    @inject(NukeCoreService)
    protected readonly nukeCore: NukeCoreService;

    @inject(NukePythonLanguageServerState)
    protected readonly languageServerState?: NukePythonLanguageServerState;

    private readonly disposables = new DisposableCollection();
    private registered = false;
    private disposed = false;

    /** Register providers after confirming the backend profile is an action-owner profile. */
    async initialize(): Promise<void> {
        if (this.registered || this.disposed) {
            return;
        }
        let info;
        try {
            info = await this.frontend.getProfileInfo();
        } catch {
            return;
        }
        if (this.disposed || !info?.nukeToolsActive || this.registered) {
            return;
        }
        this.registered = true;
        try {
            this.disposables.push(
                monaco.languages.registerCompletionItemProvider(PYTHON_LANGUAGE_ID, {
                    triggerCharacters: ['.'],
                    provideCompletionItems: async (model, position, _context, token) => {
                        if (token.isCancellationRequested) {
                            return { suggestions: [] };
                        }
                        const request = await this.buildRequest(model, position);
                        if (!request || token.isCancellationRequested) {
                            return { suggestions: [] };
                        }
                        const result = await this.frontend.complete(request);
                        if (!result?.ok || token.isCancellationRequested) {
                            return { suggestions: [] };
                        }
                        const word = model.getWordUntilPosition(position);
                        const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
                        return {
                            suggestions: result.items.map((item) => ({
                                label: item.label,
                                kind: mapCompletionKind(item.kind),
                                insertText: item.insertText ?? item.label,
                                detail: item.detail,
                                documentation: item.documentation ? { value: item.documentation } : undefined,
                                sortText: item.label,
                                range
                            }))
                        };
                    }
                })
            );
            this.disposables.push(
                monaco.languages.registerHoverProvider(PYTHON_LANGUAGE_ID, {
                    provideHover: async (model, position, token) => {
                        if (this.isLanguageServerOwned(model)) {
                            return null;
                        }
                        return this.provideJediHover(model, position, token);
                    }
                })
            );
            this.disposables.push(
                monaco.languages.registerDefinitionProvider(PYTHON_LANGUAGE_ID, {
                    provideDefinition: async (model, position, token) => {
                        if (this.isLanguageServerOwned(model)) {
                            return null;
                        }
                        return this.provideJediDefinition(model, position, token);
                    }
                })
            );
        } catch {
            this.disposables.dispose();
            this.registered = false;
        }
    }

    dispose(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        this.disposables.dispose();
        this.registered = false;
    }

    /** True while the active language server session owns this model's hover/definition. */
    protected isLanguageServerOwned(model: monaco.editor.ITextModel): boolean {
        return this.languageServerState?.isActiveForModelUri(model.uri.toString()) === true;
    }

    /** Jedi hover path shared with the language server provider's failure fallback. */
    async provideJediHover(
        model: monaco.editor.ITextModel,
        position: monaco.Position,
        token: { isCancellationRequested: boolean }
    ): Promise<{ contents: { value: string }[] } | null> {
        if (this.disposed || token.isCancellationRequested) {
            return null;
        }
        const request = await this.buildRequest(model, position);
        if (!request || token.isCancellationRequested || this.disposed) {
            return null;
        }
        const result = await this.frontend.hover(request);
        if (!result?.ok || token.isCancellationRequested || result.contents.length === 0) {
            return null;
        }
        return {
            contents: result.contents.map((value) => ({ value }))
        };
    }

    /** Jedi definition path shared with the language server provider's failure fallback. */
    async provideJediDefinition(
        model: monaco.editor.ITextModel,
        position: monaco.Position,
        token: { isCancellationRequested: boolean }
    ): Promise<{ uri: monaco.Uri; range: monaco.Range }[] | null> {
        if (this.disposed || token.isCancellationRequested) {
            return null;
        }
        const request = await this.buildRequest(model, position);
        if (!request || token.isCancellationRequested || this.disposed) {
            return null;
        }
        const result = await this.frontend.definition(request);
        if (!result?.ok || token.isCancellationRequested || result.locations.length === 0) {
            return null;
        }
        return result.locations.map((location) => ({
            uri: monaco.Uri.file(location.filePath),
            range: new monaco.Range(location.line, location.column, location.line, location.column + 1)
        }));
    }

    protected async buildRequest(
        model: monaco.editor.ITextModel,
        position: monaco.Position
    ): Promise<PythonIntelligenceRequest | undefined> {
        const uriString = model.uri.toString();
        // Notebook cells use vscode-notebook-cell: and are owned by the
        // notebook kernel target, not the Core-selected file target.
        if (!uriString.toLowerCase().startsWith('file:')) {
            return undefined;
        }
        const target = await this.resolveSelectedTarget();
        if (!target || this.disposed) {
            return undefined;
        }
        let filePath: string | undefined;
        try {
            filePath = FileUri.fsPath(new URI(uriString));
        } catch {
            filePath = undefined;
        }
        const cwd = await this.resolveCwd(filePath);
        return {
            targetId: target.id,
            targetRevision: target.revision,
            source: model.getValue(),
            line: Math.max(1, Math.floor(position.lineNumber)),
            column: Math.max(1, Math.floor(position.column)),
            ...(filePath ? { filePath } : {}),
            ...(cwd ? { cwd } : {})
        };
    }

    protected async resolveSelectedTarget(): Promise<PythonTargetRef | undefined> {
        try {
            const listed = await this.nukeCore.listPythonTargets({ searchWorkspace: true });
            const selectedId = listed?.selectedTargetId;
            if (!selectedId) {
                return undefined;
            }
            return Array.isArray(listed.targets) ? listed.targets.find((target) => target.id === selectedId) : undefined;
        } catch {
            return undefined;
        }
    }

    protected async resolveCwd(filePath: string | undefined): Promise<string | undefined> {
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
        for (const entry of roots) {
            try {
                const resource = (entry as { resource?: { path?: { fsPath?: () => string } } }).resource;
                const fsPath = resource?.path?.fsPath?.();
                if (fsPath) {
                    if (!filePath) {
                        return fsPath;
                    }
                    const normalized = fsPath.endsWith('/') || fsPath.endsWith('\\') ? fsPath : fsPath + '/';
                    if (filePath === fsPath || filePath.startsWith(normalized)) {
                        return fsPath;
                    }
                }
            } catch {
                // Skip malformed roots.
            }
        }
        if (filePath) {
            const index = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
            if (index > 0) {
                return filePath.slice(0, index);
            }
        }
        return undefined;
    }
}
