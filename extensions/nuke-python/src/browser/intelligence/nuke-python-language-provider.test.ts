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

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
    const providers: Record<string, unknown> = {};
    const register = (kind: string) =>
        vi.fn((_language: string, provider: unknown) => {
            providers[kind] = provider;
            return { dispose: vi.fn() };
        });
    return {
        providers,
        registerCompletionItemProvider: register('completion'),
        registerHoverProvider: register('hover'),
        registerDefinitionProvider: register('definition')
    };
});

vi.mock('@theia/monaco-editor-core', () => {
    class Range {
        constructor(
            readonly startLineNumber: number,
            readonly startColumn: number,
            readonly endLineNumber: number,
            readonly endColumn: number
        ) {}
    }
    return {
        Range,
        Uri: { file: (filePath: string) => ({ filePath }) },
        languages: {
            CompletionItemKind: {
                Function: 1,
                Class: 5,
                Module: 8,
                Property: 9,
                Method: 0,
                Variable: 4,
                Keyword: 17,
                Snippet: 28,
                Text: 18
            },
            registerCompletionItemProvider: mocks.registerCompletionItemProvider,
            registerHoverProvider: mocks.registerHoverProvider,
            registerDefinitionProvider: mocks.registerDefinitionProvider
        }
    };
});
vi.mock('@theia/core/lib/common/file-uri', () => ({
    FileUri: { fsPath: (uri: { toString: () => string }) => uri.toString().replace('file://', '') }
}));
vi.mock('@theia/core/lib/common/uri', () => ({
    default: class URI {
        constructor(private readonly value: string) {}
        toString(): string {
            return this.value;
        }
    }
}));
vi.mock('../nuke-python-frontend-service', () => ({ NukePythonFrontendService: class NukePythonFrontendService {} }));
vi.mock('nuke-core/lib/browser/services', () => ({ NukeCoreService: class NukeCoreService {} }));
vi.mock('@theia/workspace/lib/browser/workspace-service', () => ({ WorkspaceService: class WorkspaceService {} }));

import { NukePythonLanguageProvider } from './nuke-python-language-provider';
import { NukePythonLanguageServerState } from './nuke-python-language-server-state';

const TARGET = { id: 'target-1', kind: 'venv' as const, displayName: 'Project', revision: 'rev-1' };

function createHarness(profileInfo: { nukeToolsActive: boolean } = { nukeToolsActive: true }) {
    const frontend = {
        getProfileInfo: vi.fn(async () => ({ profile: 'native', ...profileInfo })),
        complete: vi.fn(async () => ({
            ok: true,
            items: [{ label: 'sum', kind: 'function', detail: 'def sum', documentation: 'Sum values', insertText: 'sum' }]
        })),
        hover: vi.fn(async () => ({ ok: true, contents: ['def sum(...)'] })),
        definition: vi.fn(async () => ({ ok: true, locations: [{ filePath: '/workspace/mod.py', line: 4, column: 2 }] }))
    };
    const provider = new NukePythonLanguageProvider();
    Object.assign(provider as unknown as Record<string, unknown>, {
        frontend,
        workspaceService: {
            roots: Promise.resolve([{ resource: { path: { fsPath: () => '/workspace' } } }])
        },
        nukeCore: {
            listPythonTargets: vi.fn(async () => ({ targets: [TARGET], selectedTargetId: TARGET.id }))
        }
    });
    return { provider, frontend };
}

const model = {
    uri: { toString: () => 'file:///workspace/app.py' },
    getValue: () => 'import math\nsum',
    getWordUntilPosition: () => ({ startColumn: 1, endColumn: 4 })
};

const position = { lineNumber: 2, column: 4 };
const token = { isCancellationRequested: false };

beforeEach(() => {
    for (const key of Object.keys(mocks.providers)) {
        delete mocks.providers[key];
    }
    mocks.registerCompletionItemProvider.mockClear();
    mocks.registerHoverProvider.mockClear();
    mocks.registerDefinitionProvider.mockClear();
});

describe('NukePythonLanguageProvider', () => {
    it('does not register providers when Nuke Python does not own editor actions', async () => {
        const { provider } = createHarness({ nukeToolsActive: false });
        await provider.initialize();
        expect(mocks.registerCompletionItemProvider).not.toHaveBeenCalled();
        expect(mocks.registerHoverProvider).not.toHaveBeenCalled();
        expect(mocks.registerDefinitionProvider).not.toHaveBeenCalled();
        provider.dispose();
    });

    it('registers target-aware completion, hover and definition providers when active', async () => {
        const { provider, frontend } = createHarness();
        await provider.initialize();
        expect(mocks.registerCompletionItemProvider).toHaveBeenCalledWith('python', expect.any(Object));
        expect(mocks.registerHoverProvider).toHaveBeenCalledWith('python', expect.any(Object));
        expect(mocks.registerDefinitionProvider).toHaveBeenCalledWith('python', expect.any(Object));

        const completion = mocks.providers.completion as {
            provideCompletionItems: (
                model: unknown,
                position: unknown,
                context: unknown,
                token: unknown
            ) => Promise<{
                suggestions: { label: string; kind: number; insertText: string; documentation?: { value: string } }[];
            }>;
        };
        const completions = await completion.provideCompletionItems(model, position, {}, token);
        expect(frontend.complete).toHaveBeenCalledWith({
            targetId: TARGET.id,
            targetRevision: TARGET.revision,
            source: 'import math\nsum',
            line: 2,
            column: 4,
            filePath: '/workspace/app.py',
            cwd: '/workspace'
        });
        expect(completions.suggestions[0]).toMatchObject({
            label: 'sum',
            kind: 1,
            insertText: 'sum',
            documentation: { value: 'Sum values' }
        });

        const hover = mocks.providers.hover as {
            provideHover: (model: unknown, position: unknown, token: unknown) => Promise<{ contents: { value: string }[] } | null>;
        };
        expect(await hover.provideHover(model, position, token)).toEqual({ contents: [{ value: 'def sum(...)' }] });

        const definition = mocks.providers.definition as {
            provideDefinition: (
                model: unknown,
                position: unknown,
                token: unknown
            ) => Promise<{ uri: { filePath: string }; range: { startLineNumber: number; startColumn: number } }[] | null>;
        };
        const locations = await definition.provideDefinition(model, position, token);
        expect(locations?.[0].uri.filePath).toBe('/workspace/mod.py');
        expect(locations?.[0].range.startLineNumber).toBe(4);
        expect(locations?.[0].range.startColumn).toBe(2);
        provider.dispose();
    });

    it('does not answer notebook-cell models with the Core-selected file target', async () => {
        const { provider, frontend } = createHarness();
        await provider.initialize();
        const notebookCellModel = {
            ...model,
            uri: { toString: () => 'vscode-notebook-cell:/workspace/study.ipynb#cell-1' }
        };
        const completion = mocks.providers.completion as {
            provideCompletionItems: (
                model: unknown,
                position: unknown,
                context: unknown,
                token: unknown
            ) => Promise<{ suggestions: unknown[] }>;
        };
        const hover = mocks.providers.hover as {
            provideHover: (model: unknown, position: unknown, token: unknown) => Promise<unknown>;
        };
        const definition = mocks.providers.definition as {
            provideDefinition: (model: unknown, position: unknown, token: unknown) => Promise<unknown>;
        };
        expect(await completion.provideCompletionItems(notebookCellModel, position, {}, token)).toEqual({ suggestions: [] });
        expect(await hover.provideHover(notebookCellModel, position, token)).toBeNull();
        expect(await definition.provideDefinition(notebookCellModel, position, token)).toBeNull();
        expect(await provider.provideJediHover(notebookCellModel as never, position as never, token)).toBeNull();
        expect(await provider.provideJediDefinition(notebookCellModel as never, position as never, token)).toBeNull();
        expect(frontend.complete).not.toHaveBeenCalled();
        expect(frontend.hover).not.toHaveBeenCalled();
        expect(frontend.definition).not.toHaveBeenCalled();
        provider.dispose();
    });

    it('yields hover and definition to an active language server while keeping Jedi fallback and completion available', async () => {
        const { provider, frontend } = createHarness();
        const state = new NukePythonLanguageServerState();
        Object.assign(provider as unknown as Record<string, unknown>, { languageServerState: state });
        await provider.initialize();
        const hover = mocks.providers.hover as {
            provideHover: (model: unknown, position: unknown, token: unknown) => Promise<{ contents: { value: string }[] } | null>;
        };
        const definition = mocks.providers.definition as {
            provideDefinition: (model: unknown, position: unknown, token: unknown) => Promise<unknown>;
        };
        const completion = mocks.providers.completion as {
            provideCompletionItems: (
                model: unknown,
                position: unknown,
                context: unknown,
                token: unknown
            ) => Promise<{ suggestions: { label: string }[] }>;
        };

        expect(await hover.provideHover(model, position, token)).toEqual({ contents: [{ value: 'def sum(...)' }] });
        state.setActive('session-1', '/workspace');
        expect(await hover.provideHover(model, position, token)).toBeNull();
        expect(await definition.provideDefinition(model, position, token)).toBeNull();
        expect(frontend.hover).toHaveBeenCalledTimes(1);
        expect(frontend.definition).not.toHaveBeenCalled();
        expect((await completion.provideCompletionItems(model, position, {}, token)).suggestions[0].label).toBe('sum');
        expect(await provider.provideJediDefinition(model as never, position as never, token)).toHaveLength(1);
        expect(await provider.provideJediHover(model as never, position as never, token)).toEqual({
            contents: [{ value: 'def sum(...)' }]
        });

        const outside = { ...model, uri: { toString: () => 'file:///outside/app.py' } };
        expect(await hover.provideHover(outside as never, position, token)).toEqual({ contents: [{ value: 'def sum(...)' }] });
        state.clear('other-session');
        expect(state.isActive).toBe(true);
        state.clear('session-1');
        expect(state.isActive).toBe(false);
        provider.dispose();
    });
});
