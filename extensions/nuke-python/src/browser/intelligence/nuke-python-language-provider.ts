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
 * Registers completion, hover and definition providers for Python editors.
 * Providers resolve the selected Core target for every request, send the
 * unsaved editor source to the backend helper, and never expose interpreter
 * paths or mutate documents.
 *
 * @module nuke-python/browser/intelligence
 */

import * as monaco from '@theia/monaco-editor-core';
import { inject, injectable, optional } from '@theia/core/shared/inversify';
import { Disposable, DisposableCollection } from '@theia/core/lib/common';
import { FileUri } from '@theia/core/lib/common/file-uri';
import URI from '@theia/core/lib/common/uri';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { NotebookService } from '@theia/notebook/lib/browser/service/notebook-service';
import { NotebookKernelService } from '@theia/notebook/lib/browser/service/notebook-kernel-service';
import type { NotebookModel } from '@theia/notebook/lib/browser/view-model/notebook-model';
import { CellKind, CellUri } from '@theia/notebook/lib/common';
import { NukeCoreService } from 'nuke-core/lib/browser/services';
import type { PythonTargetRef } from 'nuke-core/lib/common/python-target-protocol';
import { NukePythonFrontendService } from '../nuke-python-frontend-service';
import type { PythonIntelligenceRequest } from '../../common/nuke-python-intelligence';
import { NukePythonLanguageServerState } from './nuke-python-language-server-state';

const PYTHON_LANGUAGE_ID = 'python';
const PYTHON_LANGUAGES = new Set(['python', 'py', 'python3']);
const NOTEBOOK_CELL_URI_PREFIX = 'vscode-notebook-cell:';

function isPythonLanguage(language: string | undefined): boolean {
    return PYTHON_LANGUAGES.has((language ?? '').trim().toLowerCase());
}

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

    @inject(NotebookService)
    @optional()
    protected readonly notebookService?: NotebookService;

    @inject(NotebookKernelService)
    @optional()
    protected readonly notebookKernelService?: NotebookKernelService;

    private readonly disposables = new DisposableCollection();
    private registered = false;
    private disposed = false;

    /** Register the Monaco completion, hover and definition providers. */
    async initialize(): Promise<void> {
        if (this.registered || this.disposed) {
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
            this.disposables.push(
                monaco.languages.registerSignatureHelpProvider(PYTHON_LANGUAGE_ID, {
                    signatureHelpTriggerCharacters: ['(', ','],
                    signatureHelpRetriggerCharacters: [','],
                    provideSignatureHelp: async (model, position, token) => {
                        if (this.disposed || token.isCancellationRequested) {
                            return null;
                        }
                        const request = await this.buildRequest(model, position);
                        if (!request || token.isCancellationRequested || this.disposed) {
                            return null;
                        }
                        const result = await this.frontend.signature(request);
                        if (!result?.ok || token.isCancellationRequested || result.signatures.length === 0) {
                            return null;
                        }
                        const activeSignature =
                            typeof result.activeSignature === 'number' &&
                            Number.isInteger(result.activeSignature) &&
                            result.activeSignature >= 0 &&
                            result.activeSignature < result.signatures.length
                                ? result.activeSignature
                                : 0;
                        const activeSignatureItem = result.signatures[activeSignature];
                        const activeParameter =
                            typeof result.activeParameter === 'number' &&
                            Number.isInteger(result.activeParameter) &&
                            result.activeParameter >= 0 &&
                            result.activeParameter < activeSignatureItem.parameters.length
                                ? result.activeParameter
                                : 0;
                        return {
                            value: {
                                signatures: result.signatures.map((signature) => ({
                                    label: signature.label,
                                    ...(signature.documentation ? { documentation: signature.documentation } : {}),
                                    parameters: signature.parameters.map((parameter) => ({
                                        label: parameter.label,
                                        ...(parameter.documentation ? { documentation: parameter.documentation } : {})
                                    }))
                                })),
                                activeSignature,
                                activeParameter
                            },
                            dispose: () => undefined
                        };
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
        const normalizedUri = uriString.toLowerCase();
        if (normalizedUri.startsWith('file:')) {
            return this.buildFileRequest(model, position, uriString);
        }
        if (normalizedUri.startsWith(NOTEBOOK_CELL_URI_PREFIX)) {
            return this.buildNotebookCellRequest(model, position, uriString);
        }
        return undefined;
    }

    protected async buildFileRequest(
        model: monaco.editor.ITextModel,
        position: monaco.Position,
        uriString: string
    ): Promise<PythonIntelligenceRequest | undefined> {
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

    /**
     * Notebook cells use the notebook's selected native kernel target and a
     * synthetic source that concatenates prior Python code cells, so Jedi can
     * complete names defined in earlier cells without executing anything.
     */
    protected async buildNotebookCellRequest(
        model: monaco.editor.ITextModel,
        position: monaco.Position,
        uriString: string
    ): Promise<PythonIntelligenceRequest | undefined> {
        if (!this.notebookService || !this.notebookKernelService) {
            return undefined;
        }
        let parsed: ReturnType<typeof CellUri.parse>;
        try {
            parsed = CellUri.parse(new URI(uriString));
        } catch {
            parsed = undefined;
        }
        if (!parsed) {
            return undefined;
        }
        let notebook: NotebookModel | undefined;
        try {
            notebook = this.notebookService.getNotebookEditorModel(parsed.notebook);
        } catch {
            notebook = undefined;
        }
        if (!notebook) {
            return undefined;
        }
        let kernel: unknown;
        try {
            kernel =
                this.notebookKernelService.getSelectedNotebookKernel(notebook) ??
                this.notebookKernelService.getSelectedOrSuggestedKernel(notebook);
        } catch {
            kernel = undefined;
        }
        const target = this.resolveNotebookKernelTarget(kernel);
        if (!target || this.disposed) {
            return undefined;
        }
        const cells = Array.isArray(notebook.cells) ? notebook.cells : [];
        const currentIndex = cells.findIndex((cell) => cell.handle === parsed!.handle || cell.uri?.toString() === uriString);
        if (currentIndex < 0) {
            return undefined;
        }
        const currentCell = cells[currentIndex];
        if (currentCell.cellKind !== CellKind.Code || !isPythonLanguage(currentCell.language)) {
            return undefined;
        }
        let prior = '';
        for (let index = 0; index < currentIndex; index++) {
            const cell = cells[index];
            if (cell.cellKind !== CellKind.Code || !isPythonLanguage(cell.language)) {
                continue;
            }
            const cellSource = typeof cell.text === 'string' ? cell.text : typeof cell.source === 'string' ? cell.source : '';
            prior += `${cellSource}\n`;
        }
        const lineOffset = prior.length === 0 ? 0 : prior.split('\n').length - 1;
        let notebookPath: string | undefined;
        try {
            notebookPath = FileUri.fsPath(parsed.notebook);
        } catch {
            notebookPath = undefined;
        }
        const cwd = await this.resolveCwd(notebookPath);
        return {
            targetId: target.id,
            targetRevision: target.revision,
            source: `${prior}${model.getValue()}`,
            line: Math.max(1, Math.floor(position.lineNumber) + lineOffset),
            column: Math.max(1, Math.floor(position.column)),
            ...(cwd ? { cwd } : {})
        };
    }

    protected resolveNotebookKernelTarget(kernel: unknown): PythonTargetRef | undefined {
        if (!kernel || typeof kernel !== 'object') {
            return undefined;
        }
        const candidate = kernel as {
            target?: unknown;
            targetId?: unknown;
            targetRevision?: unknown;
        };
        const target = candidate.target;
        if (target && typeof target === 'object') {
            const record = target as Partial<PythonTargetRef>;
            if (
                typeof record.id === 'string' &&
                record.id.length > 0 &&
                typeof record.revision === 'string' &&
                record.revision.length > 0
            ) {
                return {
                    id: record.id,
                    revision: record.revision,
                    kind: record.kind ?? 'system',
                    displayName: typeof record.displayName === 'string' ? record.displayName : record.id,
                    ...(typeof record.displayPath === 'string' ? { displayPath: record.displayPath } : {}),
                    ...(typeof record.pythonVersion === 'string' ? { pythonVersion: record.pythonVersion } : {})
                };
            }
        }
        if (
            typeof candidate.targetId === 'string' &&
            candidate.targetId.length > 0 &&
            typeof candidate.targetRevision === 'string' &&
            candidate.targetRevision.length > 0
        ) {
            return {
                id: candidate.targetId,
                revision: candidate.targetRevision,
                kind: 'system',
                displayName: candidate.targetId
            };
        }
        return undefined;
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
