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
import type { NukeAnalysisRecipeRegistry } from 'nuke-core/lib/common/nuke-analysis-recipe-protocol';
import type { NukeToolsItem } from 'nuke-core/lib/common/nuke-tools-protocol';
import { NOTEBOOK_COMMANDS } from '../../common/notebook-commands';
import { NOTEBOOK_COMMAND_LABELS, NOTEBOOK_RESERVED_RESULT_KEYS } from './notebook-command-labels';
import { NukeNotebookToolsContribution } from './nuke-notebook-tools-contribution';

const EXISTING_ITEM_SPECS = [
    { id: 'nuke.notebook.newJupyterNotebook', commandId: NOTEBOOK_COMMANDS.NEW_JUPYTER_NOTEBOOK, order: 'a' },
    { id: 'nuke.notebook.chooseEnvironment', commandId: NOTEBOOK_COMMANDS.CHOOSE_ENVIRONMENT, order: 'b' },
    { id: 'nuke.notebook.openInJupyterLab', commandId: NOTEBOOK_COMMANDS.OPEN_IN_JUPYTERLAB, order: 'c1' },
    { id: 'nuke.notebook.useWorkspaceEnvironment', commandId: NOTEBOOK_COMMANDS.USE_WORKSPACE_ENVIRONMENT, order: 'c' },
    { id: 'nuke.notebook.installSupport', commandId: NOTEBOOK_COMMANDS.INSTALL_SUPPORT, order: 'd' },
    { id: 'nuke.notebook.showSessions', commandId: NOTEBOOK_COMMANDS.SHOW_SESSIONS, order: 'e' },
    { id: 'nuke.notebook.toggleOutline', commandId: NOTEBOOK_COMMANDS.TOGGLE_OUTLINE, order: 'f' }
] as const;

function createRecipeRegistry(initialRecipes: readonly string[] = []) {
    const recipes = [...initialRecipes];
    const listeners = new Set<() => void>();
    const onDidChange = (listener: () => void) => {
        listeners.add(listener);
        return { dispose: () => listeners.delete(listener) };
    };
    const registry = {
        list: () => recipes.map((id) => ({ id })),
        find: (id: string) => (recipes.includes(id) ? { id } : undefined),
        findByArtifact: () => [],
        register: () => undefined,
        onDidChange
    };
    return {
        registry: registry as unknown as NukeAnalysisRecipeRegistry,
        recipes,
        onDidChange,
        addRecipe: (id: string) => {
            recipes.push(id);
            for (const listener of [...listeners]) {
                listener();
            }
        },
        listenerCount: () => listeners.size
    };
}

function createContribution(recipes?: NukeAnalysisRecipeRegistry): NukeNotebookToolsContribution {
    const contribution = new NukeNotebookToolsContribution();
    if (recipes) {
        (contribution as unknown as { recipes?: NukeAnalysisRecipeRegistry }).recipes = recipes;
    }
    return contribution;
}

function collectItems(contribution: NukeNotebookToolsContribution): NukeToolsItem[] {
    const items: NukeToolsItem[] = [];
    contribution.registerTools({ registerItem: (item) => items.push(item) });
    return items;
}

describe('NukeNotebookToolsContribution', () => {
    it('registers every item once with stable ids, order, category and labels', () => {
        const contribution = createContribution();
        const items = collectItems(contribution);
        const expectedIds = [...EXISTING_ITEM_SPECS.map((spec) => spec.id), 'nuke.notebook.insertAnalysis'];
        expect(items.map((item) => item.id)).toEqual(expectedIds);
        expect(new Set(items.map((item) => item.id)).size).toBe(items.length);
        expect(items.length).toBe(8);

        for (const item of items) {
            expect(item.category).toEqual(['Notebook']);
            expect(item.sectionOrder).toBe('a');
            expect(item.visible?.()).toBe(true);
            expect(item.label).toBe(NOTEBOOK_COMMAND_LABELS[keyForCommandId(item.commandId)!]);
        }
        for (const spec of EXISTING_ITEM_SPECS) {
            const item = items.find((candidate) => candidate.id === spec.id);
            expect(item).toMatchObject({ commandId: spec.commandId, order: spec.order });
        }
        expect(items.find((item) => item.id === 'nuke.notebook.insertAnalysis')).toMatchObject({
            commandId: NOTEBOOK_COMMANDS.INSERT_ANALYSIS,
            order: 'g'
        });

        const secondRun = collectItems(createContribution());
        expect(secondRun.map((item) => [item.id, item.commandId, item.order, item.category, item.sectionOrder])).toEqual(
            items.map((item) => [item.id, item.commandId, item.order, item.category, item.sectionOrder])
        );
    });

    it('does not register results/output commands or domain-specific analysis actions', () => {
        const items = collectItems(createContribution());
        const reserved = new Set<string>(NOTEBOOK_RESERVED_RESULT_KEYS.map((key) => NOTEBOOK_COMMANDS[key]));
        expect(items.some((item) => reserved.has(item.commandId))).toBe(false);
        const notebookCommands = new Set<string>(Object.values(NOTEBOOK_COMMANDS));
        expect(items.every((item) => notebookCommands.has(item.commandId))).toBe(true);
        expect(items.some((item) => item.commandId.startsWith('nuke.openmc.'))).toBe(false);
        expect(items.some((item) => item.commandId.startsWith('nuke.cad.'))).toBe(false);
        expect(items.some((item) => item.commandId.startsWith('nuke.festim.'))).toBe(false);
        expect(items.some((item) => item.commandId.startsWith('nuke.openfoam.'))).toBe(false);
    });

    it('describes untitled creation and Workbench/Classic outline behavior accurately', () => {
        const items = collectItems(createContribution());
        const newNotebook = items.find((item) => item.id === 'nuke.notebook.newJupyterNotebook');
        const outline = items.find((item) => item.id === 'nuke.notebook.toggleOutline');
        expect(newNotebook?.description).toMatch(/untitled/i);
        expect(newNotebook?.description).toMatch(/without writing a file/i);
        expect(newNotebook?.description).toMatch(/Save As/);
        expect(newNotebook?.description).not.toMatch(/in the workspace/i);
        expect(outline?.description).toMatch(/Workbench outline pane/i);
        expect(outline?.description).toMatch(/Classic outline navigation picker/i);
    });

    it('registers Insert Analysis with stable identity, discovery keywords and recipe-backed enablement', () => {
        const fake = createRecipeRegistry(['openmc.summary']);
        const contribution = createContribution(fake.registry);
        const items = collectItems(contribution);
        const item = items.find((candidate) => candidate.id === 'nuke.notebook.insertAnalysis');
        expect(item).toMatchObject({
            id: 'nuke.notebook.insertAnalysis',
            label: NOTEBOOK_COMMAND_LABELS.INSERT_ANALYSIS,
            commandId: NOTEBOOK_COMMANDS.INSERT_ANALYSIS,
            category: ['Notebook'],
            sectionOrder: 'a',
            order: 'g'
        });
        expect(item?.label).toBe('Insert Analysis');
        expect(item?.visible?.()).toBe(true);
        expect(item?.enabled?.()).toBe(true);
        expect(item?.disabledReason).toMatch(/analysis recipes/i);
        for (const keyword of [
            'analysis',
            'recipe',
            'artifact',
            'statepoint',
            'hdf5',
            'cad',
            'festim',
            'csv',
            'openfoam',
            'series',
            'monitor'
        ]) {
            expect(item?.keywords).toContain(keyword);
        }
        expect(item?.onDidChangeEnabled).toBe(fake.onDidChange);

        const changed = vi.fn();
        const disposable = item?.onDidChangeEnabled?.(changed);
        fake.addRecipe('cad.document');
        expect(changed).toHaveBeenCalledTimes(1);
        disposable?.dispose();
    });

    it('keeps Insert Analysis discoverable but disabled with an actionable prerequisite when no recipes are registered', () => {
        for (const registry of [undefined, createRecipeRegistry().registry]) {
            const contribution = createContribution(registry);
            const items = collectItems(contribution);
            const item = items.find((candidate) => candidate.id === 'nuke.notebook.insertAnalysis');
            expect(item?.visible?.()).toBe(true);
            expect(item?.enabled?.()).toBe(false);
            expect(item?.disabledReason).toBeTruthy();
            expect(item?.disabledReason).toMatch(/No analysis recipes are registered in this build/i);
            expect(item?.disabledReason).toMatch(/domain extension/i);
        }

        const fake = createRecipeRegistry();
        const contribution = createContribution(fake.registry);
        const item = collectItems(contribution).find((candidate) => candidate.id === 'nuke.notebook.insertAnalysis');
        expect(item?.enabled?.()).toBe(false);
        const changed = vi.fn();
        item?.onDidChangeEnabled?.(changed);
        fake.addRecipe('openmc.summary');
        expect(changed).toHaveBeenCalledTimes(1);
        expect(item?.enabled?.()).toBe(true);
    });

    it('returns Notebook context shortcuts in order, omitting Insert Analysis without recipes', () => {
        const withRecipes = createContribution(createRecipeRegistry(['openmc.summary']).registry);
        const withoutRecipes = createContribution(createRecipeRegistry().registry);
        const widget = { id: 'notebook:file:///workspace/demo.ipynb', label: 'demo.ipynb' };
        expect(withRecipes.getWorkbenchContext(widget)).toEqual({
            section: 'Notebook',
            detail: 'demo.ipynb',
            commandIds: [NOTEBOOK_COMMANDS.CHOOSE_ENVIRONMENT, NOTEBOOK_COMMANDS.INSERT_ANALYSIS, NOTEBOOK_COMMANDS.TOGGLE_OUTLINE]
        });
        expect(withoutRecipes.getWorkbenchContext(widget)).toEqual({
            section: 'Notebook',
            detail: 'demo.ipynb',
            commandIds: [NOTEBOOK_COMMANDS.CHOOSE_ENVIRONMENT, NOTEBOOK_COMMANDS.TOGGLE_OUTLINE]
        });
    });

    it('matches notebook context by widget id, including Classic/Workbench and same-name split ids, not label', () => {
        const contribution = createContribution();
        const splitA = { id: 'notebook:file:///workspace/a/same.ipynb', label: 'same.ipynb' };
        const splitB = { id: 'notebook:file:///workspace/b/same.ipynb:1700000000000', label: 'same.ipynb' };
        expect(contribution.getWorkbenchContext(splitA)).toMatchObject({ section: 'Notebook', detail: 'same.ipynb' });
        expect(contribution.getWorkbenchContext(splitB)).toMatchObject({ section: 'Notebook', detail: 'same.ipynb' });

        expect(contribution.getWorkbenchContext({ id: 'explorer', label: 'demo.ipynb' })).toBeUndefined();
        expect(contribution.getWorkbenchContext({ id: 'terminal-1', label: 'demo.ipynb' })).toBeUndefined();
        expect(contribution.getWorkbenchContext({ id: 'nuke-cad-viewport', label: 'Model' })).toBeUndefined();
        expect(contribution.getWorkbenchContext({ id: 'nuke-tools-sidebar', label: 'Nuke Tools' })).toBeUndefined();
        expect(contribution.getWorkbenchContext({ id: 'notebook:', label: 'Notebook' })).toBeUndefined();
    });

    it('provides context for the selected main notebook while shell.currentWidget is the Nuke Tools sidebar', () => {
        const contribution = createContribution(createRecipeRegistry(['openmc.summary']).registry);
        const selectedMain = { id: 'notebook:file:///workspace/demo.ipynb', title: { label: 'demo.ipynb' } };
        const shell = {
            currentWidget: { id: 'nuke-tools-sidebar', label: 'Nuke Tools' },
            getCurrentWidget: (area: string) => (area === 'main' ? selectedMain : undefined)
        };
        const main = shell.getCurrentWidget('main');
        expect(main).toBe(selectedMain);
        expect(contribution.getWorkbenchContext({ id: main!.id, label: main!.title.label })).toEqual({
            section: 'Notebook',
            detail: 'demo.ipynb',
            commandIds: [NOTEBOOK_COMMANDS.CHOOSE_ENVIRONMENT, NOTEBOOK_COMMANDS.INSERT_ANALYSIS, NOTEBOOK_COMMANDS.TOGGLE_OUTLINE]
        });
    });
});

function keyForCommandId(commandId: string): keyof typeof NOTEBOOK_COMMANDS | undefined {
    return (Object.keys(NOTEBOOK_COMMANDS) as Array<keyof typeof NOTEBOOK_COMMANDS>).find((key) => NOTEBOOK_COMMANDS[key] === commandId);
}
