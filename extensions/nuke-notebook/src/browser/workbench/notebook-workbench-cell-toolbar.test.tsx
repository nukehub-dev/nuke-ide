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

import * as React from '@theia/core/shared/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@theia/core/lib/browser', () => ({ ContextMenuRenderer: class ContextMenuRenderer {} }));
vi.mock('@theia/core/lib/browser/context-key-service', () => ({ ContextKeyService: class ContextKeyService {} }));
vi.mock('@theia/notebook/lib/browser/contributions/notebook-cell-actions-contribution', () => ({
    NotebookCellCommands: {
        INSERT_NEW_CELL_ABOVE_COMMAND: { id: 'notebook.cell.insertCodeCellAboveAndFocusContainer' },
        INSERT_NEW_CELL_BELOW_COMMAND: { id: 'notebook.cell.insertCodeCellBelowAndFocusContainer' },
        INSERT_MARKDOWN_CELL_ABOVE_COMMAND: { id: 'notebook.cell.insertMarkdownCellAbove' },
        INSERT_MARKDOWN_CELL_BELOW_COMMAND: { id: 'notebook.cell.insertMarkdownCellBelow' },
        TOGGLE_CELL_OUTPUT: { id: 'notebook.cell.toggleOutputs' },
        CHANGE_CELL_LANGUAGE: { id: 'notebook.cell.changeLanguage' }
    }
}));
vi.mock('@theia/notebook/lib/browser/service/notebook-context-manager', () => ({
    NotebookContextManager: class NotebookContextManager {}
}));
vi.mock('@theia/notebook/lib/browser/service/notebook-editor-widget-service', () => ({
    NotebookEditorWidgetService: class NotebookEditorWidgetService {}
}));
vi.mock('@theia/notebook/lib/browser/view/notebook-cell-toolbar-factory', () => ({
    NotebookCellToolbarFactory: class NotebookCellToolbarFactory {
        renderCellToolbar(): unknown {
            return null;
        }

        renderSidebar(): unknown {
            return null;
        }
    }
}));
vi.mock('nuke-essentials/lib/theme/browser/components', () => ({
    Tooltip: (props: { children?: unknown }) => props.children
}));
vi.mock('./notebook-workbench-context', () => ({
    NotebookWorkbenchContext: class NotebookWorkbenchContext {}
}));

import { CellKind } from '@theia/notebook/lib/common';
import { WorkbenchNotebookCellToolbarFactory } from './notebook-workbench-cell-toolbar-factory';

interface FakeMenuNode {
    readonly id: string;
    readonly label: string;
    readonly icon?: string;
    readonly children?: FakeMenuNode[];
    readonly isVisible: () => boolean;
    readonly isEnabled?: () => boolean;
    readonly isEmpty?: () => boolean;
    readonly run?: () => Promise<void>;
}

const INSERT_COMMAND_IDS = [
    'notebook.cell.insertCodeCellAboveAndFocusContainer',
    'notebook.cell.insertCodeCellBelowAndFocusContainer',
    'notebook.cell.insertMarkdownCellAbove',
    'notebook.cell.insertMarkdownCellBelow',
    'notebook.cell.changeLanguage'
];

function commandNode(
    id: string,
    label: string,
    icon?: string,
    options: { readonly visible?: boolean; readonly enabled?: boolean } = {}
): FakeMenuNode {
    return {
        id,
        label,
        ...(icon ? { icon } : {}),
        isVisible: () => options.visible ?? true,
        isEnabled: () => options.enabled ?? true,
        run: vi.fn(async () => undefined)
    };
}

function submenuNode(id: string, label: string, icon: string, children: FakeMenuNode[] = []): FakeMenuNode {
    return {
        id,
        label,
        icon,
        children,
        isVisible: () => true,
        isEmpty: () => children.length === 0
    };
}

function makeCell() {
    const cell = {
        handle: 7,
        cellKind: CellKind.Code,
        language: 'python',
        source: 'print(1)',
        text: 'print(1)',
        outputs: [],
        metadata: { id: 'cell-7', metadata: { tags: [] } },
        internalMetadata: {},
        getData() {
            return {
                cellKind: this.cellKind,
                language: this.language,
                source: this.source,
                outputs: [],
                metadata: this.metadata,
                internalMetadata: this.internalMetadata
            };
        }
    };
    return cell;
}

interface HarnessOptions {
    readonly readOnly?: boolean;
    readonly commandsAvailable?: boolean;
    readonly toolbarNodes?: FakeMenuNode[];
    readonly sidebarNodes?: FakeMenuNode[];
    readonly outputSidebarNodes?: FakeMenuNode[];
}

function makeHarness(options: HarnessOptions = {}) {
    const cell = makeCell();
    const model = {
        readOnly: options.readOnly ?? false,
        metadata: { nbformat: 4, nbformat_minor: 5 },
        cells: [cell],
        applyEdits: vi.fn()
    };
    const toolbarNodes = options.toolbarNodes ?? [
        commandNode('notebook.cell.edit', 'Edit Cell', 'codicon codicon-edit'),
        commandNode('notebookActions.executeAbove', 'Execute Above Cells', 'codicon codicon-run-above'),
        commandNode('notebookActions.executeBelow', 'Execute Cell and Below', 'codicon codicon-run-below'),
        commandNode('notebook.cell.split', 'Split Cell', 'codicon codicon-split-vertical'),
        submenuNode('more', 'More', 'codicon codicon-ellipsis', []),
        commandNode('notebook.cell.delete', 'Delete Cell', 'codicon codicon-trash')
    ];
    const sidebarNodes = options.sidebarNodes ?? [commandNode('notebook.cell.execute-cell', 'Execute Cell', 'codicon codicon-play')];
    const outputSidebarNodes = options.outputSidebarNodes ?? [submenuNode('more', 'More', 'codicon codicon-ellipsis', [])];
    const menus: Record<string, FakeMenuNode[]> = {
        'notebook-cell-actions-menu': toolbarNodes,
        'code-cell-sidebar-menu': sidebarNodes,
        'code-cell-output-sidebar-menu': outputSidebarNodes
    };
    const menuRegistry = {
        getMenu: vi.fn((path: string[]) => ({ children: menus[path.join('/')] ?? [] }))
    };
    const contextDisposables: Array<ReturnType<typeof vi.fn>> = [];
    const contextManager = {
        context: {} as HTMLElement,
        scopedStore: {
            onDidChangeContext: vi.fn(() => {
                const dispose = vi.fn();
                contextDisposables.push(dispose);
                return { dispose };
            })
        },
        getCellContext: vi.fn(() => ({ match: () => true }))
    };
    const commandsAvailable = options.commandsAvailable ?? true;
    const commandRegistry = {
        getCommand: vi.fn((id: string) => (commandsAvailable && INSERT_COMMAND_IDS.includes(id) ? { id, label: id } : undefined)),
        executeCommand: vi.fn(async () => undefined)
    };
    const contextMenuRenderer = {
        render: vi.fn(() => ({ onDispose: () => ({ dispose: vi.fn() }) }))
    };
    const factory = new WorkbenchNotebookCellToolbarFactory();
    const internals = factory as unknown as Record<string, unknown>;
    internals.workbenchMenuRegistry = menuRegistry;
    internals.workbenchContextKeyService = {};
    internals.workbenchContextMenuRenderer = contextMenuRenderer;
    internals.workbenchCommandRegistry = commandRegistry;
    internals.workbenchNotebookContextManager = contextManager;
    internals.workbenchNotebookEditorWidgetService = {
        focusedEditor: { model, viewModel: { selectedCell: cell } }
    };
    const itemOptions = {
        commandArgs: () => [model, cell],
        contextMenuArgs: () => [cell]
    };
    return {
        factory,
        cell,
        model,
        itemOptions,
        menuRegistry,
        contextManager,
        contextDisposables,
        commandRegistry,
        contextMenuRenderer
    };
}

function renderToolbar(harness: ReturnType<typeof makeHarness>): string {
    const node = harness.factory.renderCellToolbar(['notebook-cell-actions-menu'], harness.cell as never, harness.itemOptions as never);
    return renderToStaticMarkup(node as React.ReactElement);
}

function renderSidebar(
    harness: ReturnType<typeof makeHarness>,
    menuPath: string[] = ['code-cell-sidebar-menu'],
    itemOptions: unknown = harness.itemOptions
): string {
    const node = harness.factory.renderSidebar(menuPath, harness.cell as never, itemOptions as never);
    return renderToStaticMarkup(node as React.ReactElement);
}

describe('WorkbenchNotebookCellToolbarFactory rendering', () => {
    it('renders compact icon-only accessible buttons and workbench menus without native title attributes', () => {
        const harness = makeHarness();
        const markup = renderToolbar(harness);
        expect(markup).toContain('class="theia-notebook-cell-toolbar nuke-notebook-workbench-cell-toolbar"');
        expect(markup).toContain('role="toolbar"');
        expect(markup).toContain('aria-label="Cell actions"');
        expect(markup).toContain('type="button"');
        expect(markup).not.toMatch(/\btitle=/);
        expect(markup).toContain('aria-label="Insert"');
        expect(markup).toContain('aria-label="Cell"');
        expect(markup).toContain('aria-label="More"');
        expect(markup).toContain('nuke-notebook-workbench-cell-toolbar-persistent');
        expect(markup).toContain('aria-haspopup="menu"');
        expect(markup).toContain('aria-expanded="false"');
        expect(markup).toContain('theia-notebook-cell-toolbar-item');
        expect(markup).toContain('nuke-notebook-workbench-cell-button-icon-only');
        expect(markup).not.toContain('nuke-notebook-workbench-cell-button-labeled');
        expect(markup).toContain('nuke-notebook-workbench-cell-icon');
        expect(markup).toContain('aria-hidden="true"');
        expect(markup).toContain('tabindex="0"');
        expect(markup).toContain('tabindex="-1"');
        expect(markup).not.toContain('aria-label="Hidden Action"');
        // Stock commands spill into the compact More menu instead of widening the toolbar.
        expect(markup).not.toContain('aria-label="Edit Cell"');
        expect(markup).not.toContain('aria-label="Execute Above Cells"');
    });

    it('hides insertion actions when the model is read-only or commands are absent', () => {
        const readOnly = renderToolbar(makeHarness({ readOnly: true }));
        expect(readOnly).not.toContain('aria-label="Insert"');
        expect(readOnly).toContain('aria-label="Cell"');
        expect(readOnly).not.toMatch(/\btitle=/);

        const noCommands = renderToolbar(makeHarness({ commandsAvailable: false }));
        expect(noCommands).not.toContain('aria-label="Insert"');
        expect(noCommands).toContain('aria-label="Cell"');
    });

    it('hides an empty linked More group and names a populated extension menu', () => {
        const sidebar = (nodes: FakeMenuNode[]) => {
            const h = makeHarness({
                outputSidebarNodes: [submenuNode('more', 'More', 'codicon codicon-ellipsis', [submenuNode('contributed', '', '', nodes)])]
            });
            return renderSidebar(h, ['code-cell-output-sidebar-menu'], { contextMenuArgs: () => [h.model, h.cell, undefined] });
        };
        expect(sidebar([])).not.toContain('aria-haspopup="menu"');
        expect(sidebar([commandNode('plugin.action', 'Inspect')])).toContain('aria-label="Extension actions"');
    });

    it('marks disabled stock actions as aria-disabled and preserves stock submenus', () => {
        const harness = makeHarness({
            readOnly: true,
            toolbarNodes: [
                commandNode('notebook.cell.edit', 'Edit Cell', 'codicon codicon-edit', { enabled: false }),
                submenuNode('more', 'More', 'codicon codicon-ellipsis', [commandNode('third.party', 'Third Party')])
            ]
        });
        const markup = renderToolbar(harness);
        expect(markup).toContain('aria-label="Edit Cell"');
        expect(markup).toContain('aria-disabled="true"');
        expect(markup).toContain('aria-label="More"');
        expect(markup).toContain('aria-haspopup="menu"');
        expect(markup).not.toMatch(/\btitle=/);
    });

    it('renders a persistent ellipsis actions trigger inside idle code cards', () => {
        const harness = makeHarness();
        const node = harness.factory.renderCellActionsTrigger(
            ['notebook-cell-actions-menu'],
            harness.cell as never,
            harness.itemOptions as never
        );
        const markup = renderToStaticMarkup(node as React.ReactElement);
        expect(markup).toContain('class="nuke-notebook-workbench-cell-actions-trigger"');
        expect(markup).toContain('aria-label="Cell actions"');
        expect(markup).toContain('aria-haspopup="menu"');
        expect(markup).toContain('aria-expanded="false"');
        expect(markup).toContain('codicon-ellipsis');
        expect(markup).not.toMatch(/\btitle=/);
    });

    it('renders vertical accessible sidebar run and output menu controls with stable classes', () => {
        const harness = makeHarness();
        const sidebar = renderSidebar(harness);
        expect(sidebar).toContain('class="theia-notebook-cell-sidebar-toolbar nuke-notebook-workbench-cell-sidebar-actions"');
        expect(sidebar).toContain('role="toolbar"');
        expect(sidebar).toContain('aria-orientation="vertical"');
        expect(sidebar).toContain('aria-label="Execute Cell"');
        expect(sidebar).toContain('theia-notebook-cell-toolbar-item');
        expect(sidebar).toContain('nuke-notebook-workbench-cell-sidebar-button');
        expect(sidebar).toContain('type="button"');
        expect(sidebar).not.toMatch(/\btitle=/);

        const output = renderSidebar(harness, ['code-cell-output-sidebar-menu'], {
            contextMenuArgs: () => [harness.model, harness.cell, undefined]
        });
        expect(output).not.toContain('aria-haspopup="menu"');
        expect(output).not.toMatch(/\btitle=/);
    });

    it('subscribes to scoped context changes on each render and disposes the prior subscription', () => {
        const harness = makeHarness();
        renderToolbar(harness);
        expect(harness.contextManager.scopedStore.onDidChangeContext).toHaveBeenCalledTimes(1);
        const firstDispose = harness.contextDisposables[0];
        expect(firstDispose).not.toHaveBeenCalled();
        renderToolbar(harness);
        expect(harness.contextManager.scopedStore.onDidChangeContext).toHaveBeenCalledTimes(2);
        expect(firstDispose).toHaveBeenCalledTimes(1);
    });
});
