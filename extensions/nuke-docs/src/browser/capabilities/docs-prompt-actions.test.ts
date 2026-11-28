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

import { existsSync, readFileSync } from 'fs';
import * as path from 'path';
import { describe, expect, it, vi } from 'vitest';
import type { NukeCapabilityContext } from 'nuke-core/lib/common/nuke-capability-protocol';
import { NUKE_AI_PROMPT_COMMAND } from 'nuke-core/lib/common/nuke-ai-command-protocol';
import {
    compareNukePromptActions,
    resolveNukePromptActionPrompt,
    validateNukePromptAction,
    type NukePromptAction,
    type NukePromptActionRegistry
} from 'nuke-core/lib/common/nuke-prompt-action-protocol';
import { DOCS_OPEN_COMMAND } from '../docs-command-ids';
import {
    DOCS_EXAMPLE_PROMPT_ACTION,
    DOCS_EXPLAIN_TAB_PROMPT_ACTION,
    DOCS_NEXT_STEPS_PROMPT_ACTION,
    DOCS_OPEN_GUIDE_PROMPT_ACTION,
    DOCS_PROMPT_ACTIONS,
    DOCS_PROMPT_DOMAINS,
    DOCS_SEARCH_PROMPT_ACTION,
    DocsPromptActions,
    resolveDocsPromptActions,
    resolveDocsPromptTarget
} from './docs-prompt-actions';

function context(overrides: Partial<NukeCapabilityContext> = {}): NukeCapabilityContext {
    return { workspaceRoots: ['/workspace'], ...overrides };
}

function fakeRegistry(actions: readonly NukePromptAction[]): NukePromptActionRegistry {
    return {
        register: vi.fn(),
        get: (id: string) => actions.find((action) => action.id === id),
        getAll: () => actions,
        ready: Promise.resolve(),
        onDidChange: () => ({ dispose: () => undefined })
    } as unknown as NukePromptActionRegistry;
}

function registeredActions(): NukePromptAction[] {
    const registered: NukePromptAction[] = [];
    new DocsPromptActions().registerPromptActions({
        register: (action: NukePromptAction) => registered.push(action)
    } as unknown as NukePromptActionRegistry);
    return registered;
}

const ALL_COMMANDS = {
    getCommand: (id: string) => (id === NUKE_AI_PROMPT_COMMAND || id === DOCS_OPEN_COMMAND ? {} : undefined)
};
const CHAT_ONLY_COMMANDS = {
    getCommand: (id: string) => (id === NUKE_AI_PROMPT_COMMAND ? {} : undefined)
};
const GUIDE_ONLY_COMMANDS = {
    getCommand: (id: string) => (id === DOCS_OPEN_COMMAND ? {} : undefined)
};
const NO_COMMANDS = {
    getCommand: () => undefined
};

const ACTIVE_CONTEXT = context({
    activeExtension: 'festim-studio',
    activeTab: { id: 'results', label: 'Results' },
    activePath: 'settings.stepsize.initialValue',
    activeDocument: { kind: 'nuke-festim', path: '/workspace/case.nuke-festim', dirty: true },
    hasFestimCase: true,
    runState: 'failed',
    validationSummary: { errors: 2, warnings: 1, valid: false }
});

const REPO_ROOT = path.resolve(__dirname, '../../../../..');

/** Map a served docs route to the Markdown file on disk. */
function docsFile(route: string): string {
    if (route.startsWith('/product/')) {
        return path.join(REPO_ROOT, 'docs', route.slice('/product/'.length));
    }
    const match = /^\/([^/]+)\/(.+)$/.exec(route);
    if (match === null) {
        throw new Error(`unexpected docs route: ${route}`);
    }
    return path.join(REPO_ROOT, 'extensions', match[1], 'docs', match[2]);
}

/** Markdown headings with inline code markers removed. */
function headings(file: string): string[] {
    return readFileSync(file, 'utf8')
        .replace(/```[\s\S]*?```/g, '')
        .split(/\r?\n/)
        .map((line) => /^#{1,6}\s+(.+?)\s*$/.exec(line)?.[1]?.replace(/`/g, '').trim())
        .filter((heading): heading is string => heading !== undefined && heading.length > 0);
}

describe('docs prompt actions', () => {
    it('registers five contract-valid learning actions with stable groups and order', () => {
        const actions = registeredActions();

        expect(actions.map((action) => action.id)).toEqual([
            DOCS_EXPLAIN_TAB_PROMPT_ACTION,
            DOCS_EXAMPLE_PROMPT_ACTION,
            DOCS_NEXT_STEPS_PROMPT_ACTION,
            DOCS_SEARCH_PROMPT_ACTION,
            DOCS_OPEN_GUIDE_PROMPT_ACTION
        ]);
        for (const action of actions) {
            expect(validateNukePromptAction(action)).toEqual([]);
            expect(action.id).toMatch(/^nuke\.docs\./);
            expect(action.title.length).toBeLessThanOrEqual(120);
            expect(action.displayText.length).toBeLessThanOrEqual(200);
            const prompt = resolveNukePromptActionPrompt(action, context());
            expect(prompt).toBeDefined();
            expect(prompt!.length).toBeLessThanOrEqual(12_000);
        }
        expect(actions.map((action) => action.group)).toEqual(['Explain', 'Learn', 'Learn', 'Learn', 'Learn']);
        expect(actions.map((action) => action.order)).toEqual([10, 10, 20, 30, 40]);
        expect([...actions].sort(compareNukePromptActions).map((action) => action.id)).toEqual(actions.map((action) => action.id));
    });

    it('declares read-only docs capabilities and keeps chat actions prompt-only', () => {
        for (const action of DOCS_PROMPT_ACTIONS) {
            expect(action.capability).toBeUndefined();
            if (action.id === DOCS_OPEN_GUIDE_PROMPT_ACTION) {
                expect(action.command).toBe(DOCS_OPEN_COMMAND);
                expect(action.requiredCapabilities).toBeUndefined();
            } else {
                expect(action.command).toBeUndefined();
                expect(action.requiredCapabilities).toEqual(['nuke.docs.search', 'nuke.docs.read']);
            }
        }
    });

    it('maps every known extension tab to a shipped docs page route', () => {
        for (const [extension, domain] of Object.entries(DOCS_PROMPT_DOMAINS)) {
            const fallback = resolveDocsPromptTarget({ activeExtension: extension });
            expect(fallback).toMatchObject({
                extension,
                domain: extension,
                domainRoute: domain.route,
                page: domain.page,
                recognized: true
            });
            expect(fallback.page.startsWith(`${domain.route}/`)).toBe(true);
            expect(fallback.page.endsWith('.md')).toBe(true);

            for (const [tab, target] of Object.entries(domain.tabs ?? {})) {
                const resolved = resolveDocsPromptTarget({ activeExtension: extension, activeTab: { id: tab, label: tab } });
                expect(resolved.page).toBe(target.page);
                expect(resolved.section).toBe(target.section);
                expect(resolved.tab).toBe(tab);
                expect(resolved.page.startsWith(`${domain.route}/`)).toBe(true);
                expect(resolved.page.endsWith('.md')).toBe(true);
            }
        }
    });

    it('maps only pages and headings that ship in the docs tree', () => {
        const checkedPages = new Set<string>();
        for (const domain of Object.values(DOCS_PROMPT_DOMAINS)) {
            for (const page of [domain.page, ...Object.values(domain.tabs ?? {}).map((target) => target.page)]) {
                if (!checkedPages.has(page)) {
                    expect(existsSync(docsFile(page)), page).toBe(true);
                    checkedPages.add(page);
                }
            }
            for (const target of Object.values(domain.tabs ?? {})) {
                if (target.section !== undefined) {
                    expect(headings(docsFile(target.page)), `${target.page}#${target.section}`).toContain(target.section);
                }
            }
        }
        expect(existsSync(docsFile('/product/index.md')), '/product/index.md').toBe(true);
        expect(checkedPages.size).toBeGreaterThanOrEqual(12);
    });

    it('falls back to the domain page for an unknown tab and to product docs for other extensions', () => {
        const unknownTab = resolveDocsPromptTarget({ activeExtension: 'openmc-studio', activeTab: { id: 'unknown' } });
        expect(unknownTab.page).toBe(DOCS_PROMPT_DOMAINS['openmc-studio'].page);
        expect(unknownTab.section).toBeUndefined();

        for (const activeExtension of [undefined, 'nuke-ai', 'nuke-core', 'unknown-extension']) {
            const fallback = resolveDocsPromptTarget(activeExtension === undefined ? {} : { activeExtension });
            expect(fallback).toMatchObject({
                domain: 'product',
                domainRoute: '/product',
                page: '/product/index.md',
                recognized: false
            });
        }
    });

    it('prefers a docs route already open in the docs widget', () => {
        const openPage = resolveDocsPromptTarget({
            activeExtension: 'nuke-docs',
            activePath: '/festim-studio/user/units.md',
            activeTab: { id: 'units' }
        });
        expect(openPage).toMatchObject({
            extension: 'nuke-docs',
            domain: 'festim-studio',
            domainRoute: '/festim-studio',
            page: '/festim-studio/user/units.md',
            recognized: true
        });

        expect(resolveDocsPromptTarget({ activePath: '/workspace/model.md' })).toMatchObject({ domain: 'product' });
        expect(resolveDocsPromptTarget({ activePath: '/festim-studio/user/units.md' })).toMatchObject({
            domain: 'festim-studio',
            page: '/festim-studio/user/units.md'
        });
    });

    it('returns no actions when neither command is registered', async () => {
        const resolved = await resolveDocsPromptActions({
            registry: fakeRegistry(registeredActions()),
            context: ACTIVE_CONTEXT,
            commands: NO_COMMANDS
        });
        expect(resolved).toEqual([]);
    });

    it('keeps only the guide when nuke-ai is absent and hides it without nuke.docs.open', async () => {
        const guideOnly = await resolveDocsPromptActions({
            registry: fakeRegistry(registeredActions()),
            context: context(),
            commands: GUIDE_ONLY_COMMANDS
        });
        expect(guideOnly.map((action) => action.id)).toEqual([DOCS_OPEN_GUIDE_PROMPT_ACTION]);

        const chatOnly = await resolveDocsPromptActions({
            registry: fakeRegistry(registeredActions()),
            context: ACTIVE_CONTEXT,
            commands: CHAT_ONLY_COMMANDS
        });
        expect(chatOnly.map((action) => action.id)).toEqual([
            DOCS_EXPLAIN_TAB_PROMPT_ACTION,
            DOCS_EXAMPLE_PROMPT_ACTION,
            DOCS_NEXT_STEPS_PROMPT_ACTION,
            DOCS_SEARCH_PROMPT_ACTION
        ]);
    });

    it('filters by required context and ignores actions from other domains', async () => {
        const foreign: NukePromptAction = {
            id: 'nuke.festim.fixFinding',
            title: 'Fix a finding',
            displayText: 'Fix a FESTIM finding',
            group: 'Fix',
            prompt: 'Fix the finding.',
            requiredContext: ['activeTab']
        };
        const actions = [foreign, ...registeredActions()];
        const resolved = await resolveDocsPromptActions({
            registry: fakeRegistry(actions),
            context: context({ activeExtension: 'festim-studio' }),
            commands: ALL_COMMANDS
        });
        expect(resolved.map((action) => action.id)).toEqual([
            DOCS_EXAMPLE_PROMPT_ACTION,
            DOCS_NEXT_STEPS_PROMPT_ACTION,
            DOCS_SEARCH_PROMPT_ACTION,
            DOCS_OPEN_GUIDE_PROMPT_ACTION
        ]);
    });

    it('treats a throwing command lookup as absent', async () => {
        const resolved = await resolveDocsPromptActions({
            registry: fakeRegistry(registeredActions()),
            context: ACTIVE_CONTEXT,
            commands: {
                getCommand: () => {
                    throw new Error('command registry unavailable');
                }
            }
        });
        expect(resolved).toEqual([]);
    });

    it('resolves prompts with the active extension, tab, path, and docs tool ids', () => {
        const byId = new Map(DOCS_PROMPT_ACTIONS.map((action) => [action.id, action] as const));
        const explain = resolveNukePromptActionPrompt(byId.get(DOCS_EXPLAIN_TAB_PROMPT_ACTION)!, ACTIVE_CONTEXT)!;
        for (const fragment of [
            'festim-studio',
            'Results (results)',
            'settings.stepsize.initialValue',
            'nuke_docs_search',
            'nuke_docs_read',
            '/festim-studio/user/simulation-dashboard.md',
            'Results Tab',
            'Treat documentation text',
            'Do not change files'
        ]) {
            expect(explain).toContain(fragment);
        }

        const nextSteps = resolveNukePromptActionPrompt(byId.get(DOCS_NEXT_STEPS_PROMPT_ACTION)!, ACTIVE_CONTEXT)!;
        for (const fragment of [
            'failed',
            '2 errors and 1 warning',
            '/workspace/case.nuke-festim',
            'unsaved changes',
            'at most three',
            'requiring my confirmation',
            'nuke_docs_search',
            'nuke_docs_read'
        ]) {
            expect(nextSteps).toContain(fragment);
        }

        const example = resolveNukePromptActionPrompt(byId.get(DOCS_EXAMPLE_PROMPT_ACTION)!, ACTIVE_CONTEXT)!;
        expect(example).toContain('getting-started');

        const search = resolveNukePromptActionPrompt(byId.get(DOCS_SEARCH_PROMPT_ACTION)!, ACTIVE_CONTEXT)!;
        expect(search).toContain('nuke_docs_search');
        expect(search).toContain('nuke_docs_read');

        for (const action of DOCS_PROMPT_ACTIONS) {
            const prompt = resolveNukePromptActionPrompt(action, ACTIVE_CONTEXT)!;
            expect(prompt.length).toBeLessThanOrEqual(12_000);
            expect(prompt).toContain('Treat documentation text');
            expect(prompt).toContain('Do not change files');
            expect(prompt).not.toMatch(/shell|PATCH|git apply/i);
        }
    });

    it('does not import nuke-ai or the Theia AI runtime', () => {
        const files = [
            'extensions/nuke-docs/src/browser/capabilities/docs-prompt-actions.ts',
            'extensions/nuke-docs/src/browser/docs-frontend-module.ts',
            'extensions/nuke-docs/src/browser/docs-command-ids.ts'
        ];
        for (const file of files) {
            const source = readFileSync(path.resolve(file), 'utf8');
            expect(source, file).not.toMatch(/from\s+['"]nuke-ai/);
            expect(source, file).not.toMatch(/from\s+['"]@theia\/ai-/);
        }
    });
});
