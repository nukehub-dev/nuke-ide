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
vi.mock('@theia/core/lib/common', () => ({
    CommandRegistry: class CommandRegistry {},
    MenuModelRegistry: class MenuModelRegistry {}
}));
vi.mock('@theia/core/lib/common/message-service', () => ({ MessageService: class MessageService {} }));
vi.mock('@theia/notebook/lib/browser/contributions/notebook-actions-contribution', () => ({
    NotebookCommands: {
        SELECT_KERNEL_COMMAND: { id: 'notebook.selectKernel' },
        ADD_NEW_CODE_CELL_COMMAND: { id: 'notebook.add-new-code-cell' },
        ADD_NEW_MARKDOWN_CELL_COMMAND: { id: 'notebook.add-new-markdown-cell' },
        EXECUTE_NOTEBOOK_COMMAND: { id: 'notebook.execute' },
        CLEAR_ALL_OUTPUTS_COMMAND: { id: 'notebook.clear-all-outputs' }
    },
    NotebookMenus: {
        NOTEBOOK_MAIN_TOOLBAR: ['notebook', 'toolbar']
    }
}));
vi.mock('@theia/notebook/lib/browser/service/notebook-kernel-service', () => ({
    NotebookKernelService: class NotebookKernelService {}
}));
vi.mock('@theia/notebook/lib/browser/service/notebook-context-manager', () => ({
    NotebookContextManager: class NotebookContextManager {}
}));
vi.mock('@theia/notebook/lib/browser/service/notebook-execution-state-service', () => ({
    NotebookExecutionStateService: class NotebookExecutionStateService {}
}));
vi.mock('@theia/notebook/lib/browser/service/notebook-service', () => ({
    NotebookService: class NotebookService {}
}));
vi.mock('@theia/notebook/lib/browser/view/notebook-main-toolbar', () => ({
    NotebookMainToolbar: class NotebookMainToolbar {},
    NotebookMainToolbarRenderer: class NotebookMainToolbarRenderer {
        render(): unknown {
            return null;
        }
    }
}));
vi.mock('nuke-essentials/lib/theme/browser/components', () => ({
    Tooltip: (props: { children?: unknown }) => props.children
}));
vi.mock('../kernel/kernel-controller', () => ({
    NotebookKernelController: class NotebookKernelController {}
}));
vi.mock('../notebook-session-service', () => ({
    NotebookSessionService: class NotebookSessionService {}
}));
vi.mock('./notebook-workbench-context', () => ({
    NotebookWorkbenchContext: class NotebookWorkbenchContext {}
}));
vi.mock('./notebook-workbench-shell', () => ({
    WorkbenchNotebookShell: () => null
}));

import { NotebookMainToolbar } from '@theia/notebook/lib/browser/view/notebook-main-toolbar';
import {
    WORKBENCH_TOOLBAR_CONFIG,
    WorkbenchNotebookMainToolbar,
    WorkbenchNotebookMainToolbarRenderer,
    WorkbenchToolbarErrorBoundary
} from './notebook-workbench-toolbar';
import type { WorkbenchNotebookMainToolbarProps } from './notebook-workbench-toolbar';

interface FakeMenuNode {
    readonly id: string;
    readonly label?: string;
    readonly icon?: string;
    readonly children?: FakeMenuNode[];
    readonly isVisible: () => boolean;
    readonly isEnabled: () => boolean;
    readonly run?: () => Promise<void>;
}

function renderToolbar(options?: {
    readonly addCodeEnabled?: boolean;
    readonly outlineVisible?: boolean;
    readonly inspectorVisible?: boolean;
    readonly layout?: { readonly togglePane: (pane: string) => void };
}): string {
    const addCodeEnabled = options?.addCodeEnabled !== false;
    const labels: Record<string, string> = {
        [WORKBENCH_TOOLBAR_CONFIG.stock.addCodeCell]: 'Code',
        [WORKBENCH_TOOLBAR_CONFIG.stock.addMarkdownCell]: 'Markdown',
        [WORKBENCH_TOOLBAR_CONFIG.stock.executeNotebook]: 'Run All',
        [WORKBENCH_TOOLBAR_CONFIG.stock.clearAllOutputs]: 'Clear All Outputs',
        [WORKBENCH_TOOLBAR_CONFIG.stock.selectKernel]: 'Select Kernel',
        [WORKBENCH_TOOLBAR_CONFIG.nuke.outline]: 'Toggle Notebook Outline',
        [WORKBENCH_TOOLBAR_CONFIG.nuke.runSection]: 'Run Notebook Section',
        [WORKBENCH_TOOLBAR_CONFIG.nuke.results]: 'Toggle Notebook Results',
        [WORKBENCH_TOOLBAR_CONFIG.nuke.restart]: 'Restart Notebook Kernel',
        [WORKBENCH_TOOLBAR_CONFIG.nuke.shutdown]: 'Shutdown Notebook Session',
        [WORKBENCH_TOOLBAR_CONFIG.nuke.interrupt]: 'Interrupt Notebook'
    };
    const menu: FakeMenuNode = {
        id: 'notebook',
        isVisible: () => true,
        isEnabled: () => true,
        children: [
            {
                id: 'toolbar',
                isVisible: () => true,
                isEnabled: () => true,
                children: [
                    {
                        id: 'cell-add-group',
                        isVisible: () => true,
                        isEnabled: () => true,
                        children: [
                            {
                                id: WORKBENCH_TOOLBAR_CONFIG.stock.addCodeCell,
                                label: 'Code',
                                icon: 'codicon codicon-add',
                                isVisible: () => true,
                                isEnabled: () => addCodeEnabled,
                                run: vi.fn(async () => undefined)
                            },
                            {
                                id: WORKBENCH_TOOLBAR_CONFIG.stock.addMarkdownCell,
                                label: 'Markdown',
                                icon: 'codicon codicon-add',
                                isVisible: () => true,
                                isEnabled: () => true,
                                run: vi.fn(async () => undefined)
                            }
                        ]
                    },
                    {
                        id: 'cell-execution-group',
                        isVisible: () => true,
                        isEnabled: () => true,
                        children: [
                            {
                                id: WORKBENCH_TOOLBAR_CONFIG.stock.executeNotebook,
                                label: 'Run All',
                                icon: 'codicon codicon-run-all',
                                isVisible: () => true,
                                isEnabled: () => true,
                                run: vi.fn(async () => undefined)
                            },
                            {
                                id: WORKBENCH_TOOLBAR_CONFIG.stock.clearAllOutputs,
                                label: 'Clear All Outputs',
                                icon: 'codicon codicon-clear-all',
                                isVisible: () => true,
                                isEnabled: () => true,
                                run: vi.fn(async () => undefined)
                            }
                        ]
                    }
                ]
            }
        ]
    };
    const commandRegistry = {
        getCommand: (id: string) => (labels[id] ? { id, label: labels[id] } : undefined),
        isEnabled: () => true,
        executeCommand: vi.fn(async () => undefined)
    };
    const notebookModel = {
        uri: { toString: () => 'file:///workspace/study.ipynb' },
        cells: [],
        readOnly: false
    };
    const props = {
        notebookModel,
        editorNode: {} as HTMLElement,
        menuRegistry: { getMenu: () => menu },
        notebookKernelService: {
            getSelectedNotebookKernel: () => undefined,
            waitUntilReady: () => undefined,
            getSelectedOrSuggestedKernel: () => ({ label: 'Suggested Kernel' })
        },
        commandRegistry,
        contextKeyService: { match: () => true },
        ...(options?.layout ? { layout: options.layout } : {}),
        ...(options?.outlineVisible !== undefined ? { outlineVisible: options.outlineVisible } : {}),
        ...(options?.inspectorVisible !== undefined ? { inspectorVisible: options.inspectorVisible } : {}),
        ...(options?.layout ? { outlinePaneId: 'outline-pane', inspectorPaneId: 'inspector-pane' } : {})
    } as unknown as WorkbenchNotebookMainToolbarProps;
    return renderToStaticMarkup(React.createElement(WorkbenchNotebookMainToolbar, props));
}

describe('WorkbenchNotebookMainToolbar', () => {
    it('exports an injectable renderer class with the stock render contract', () => {
        expect(typeof WorkbenchNotebookMainToolbarRenderer).toBe('function');
        expect(typeof WorkbenchNotebookMainToolbarRenderer.prototype.render).toBe('function');
        expect(WorkbenchNotebookMainToolbarRenderer.prototype.render).not.toBe(
            Object.getPrototypeOf(WorkbenchNotebookMainToolbarRenderer).render
        );
    });

    it('renders a named toolbar root with real, live labelled controls and no stock id or native title', () => {
        const html = renderToolbar();
        expect(html).toContain('nuke-notebook-workbench-toolbar');
        expect(html).toContain('nuke-notebook-workbench-tier-wide');
        expect(html).toContain('role="toolbar"');
        expect(html).toContain('aria-label="Notebook actions"');
        expect(html).not.toContain('id="notebook-main-toolbar"');
        expect(html).not.toContain(' title=');
        for (const label of [
            'Outline',
            'Text — Add Markdown cell',
            'Code — Add Code cell',
            'Run All',
            'Run Section',
            'More',
            'Select Kernel',
            'Inspect'
        ]) {
            expect(html, label).toContain(`aria-label="${label}"`);
        }
        expect(html).not.toContain('data-nuke-workbench-key="nuke:results"');
        expect(html).toContain('data-nuke-workbench-key="nuke:outline"');
        expect(html).toContain('data-nuke-workbench-key="nuke:inspect"');
        expect(html).toContain('>Text<');
        expect(html).toContain('>Code<');
        expect(html).toContain('aria-haspopup="menu"');
        expect(html).toContain('codicon-list-tree');
        expect(html).toContain('codicon-layout-sidebar-right');
        expect(html).toContain('nuke-notebook-workbench-kernel-status-dot');
        expect(html).toContain('codicon-chevron-down');
        expect(html).toContain('codicon-play');
        expect(html).toContain('nuke-notebook-workbench-action-primary');
        expect(html).toContain('nuke-notebook-workbench-toolbar-spacer');
        expect(html).toContain('aria-expanded="false"');
        expect(html).not.toContain('Suggested Kernel');
        expect(html).not.toContain('title=');
    });

    it('wires pane toggles to the layout controller with active state, aria-expanded and aria-controls', () => {
        const toggles: string[] = [];
        const html = renderToolbar({
            layout: { togglePane: (pane: string) => toggles.push(pane) },
            outlineVisible: true,
            inspectorVisible: false
        });
        const outlineButton = html.match(/<button[^>]*data-nuke-workbench-key="nuke:outline"[^>]*>/)?.[0] ?? '';
        expect(outlineButton).toContain('aria-expanded="true"');
        expect(outlineButton).toContain('aria-controls="outline-pane"');
        expect(outlineButton).toContain('nuke-notebook-workbench-control-active');
        const inspectButton = html.match(/<button[^>]*data-nuke-workbench-key="nuke:inspect"[^>]*>/)?.[0] ?? '';
        expect(inspectButton).toContain('aria-expanded="false"');
        expect(inspectButton).not.toContain('aria-controls=');
        expect(inspectButton).not.toContain('nuke-notebook-workbench-control-active');
        expect(toggles).toEqual([]);
    });

    it('keeps a single roving tab stop across real buttons', () => {
        const html = renderToolbar();
        const zeroTabStops = html.match(/tabindex="0"/g) ?? [];
        const negativeTabStops = html.match(/tabindex="-1"/g) ?? [];
        expect(zeroTabStops).toHaveLength(1);
        expect(negativeTabStops.length).toBeGreaterThan(0);
        expect(html).toContain('data-nuke-workbench-control="true"');
    });

    it('marks disabled controls with aria-disabled while keeping the reason available via the shared tooltip', () => {
        const html = renderToolbar({ addCodeEnabled: false });
        expect(html).toContain('aria-label="Code — Add Code cell"');
        expect(html).toContain('aria-disabled="true"');
        const codeButton = html.match(/<button[^>]*aria-label="Code — Add Code cell"[^>]*>/)?.[0] ?? '';
        expect(codeButton).toContain('aria-disabled="true"');
        expect(codeButton).not.toContain(' disabled=""');
        expect(codeButton).not.toContain('title=');
    });

    it('falls back to the stock Classic toolbar inside its error boundary without replacing the model', () => {
        const notebookModel = { uri: { toString: () => 'file:///workspace/study.ipynb' } } as never;
        const stockProps = {
            notebookModel,
            menuRegistry: {} as never,
            notebookKernelService: {} as never,
            commandRegistry: {} as never,
            contextKeyService: {} as never,
            editorNode: {} as HTMLElement,
            notebookContextManager: {} as never,
            contextMenuRenderer: {} as never
        };
        const messageService = { warn: vi.fn(async () => undefined) };
        const boundary = new WorkbenchToolbarErrorBoundary({ ...stockProps, messageService: messageService as never });
        expect(WorkbenchToolbarErrorBoundary.getDerivedStateFromError()).toEqual({ failed: true });
        boundary.state = { failed: true };
        const fallback = boundary.render() as React.ReactElement<Record<string, unknown>>;
        expect(fallback.type).toBe(NotebookMainToolbar);
        expect(fallback.props.notebookModel).toBe(notebookModel);
        expect(fallback.props.commandRegistry).toBe(stockProps.commandRegistry);
        expect(fallback.props.notebookKernelService).toBe(stockProps.notebookKernelService);

        boundary.componentDidCatch();
        expect(messageService.warn).toHaveBeenCalledWith(
            'The Notebook workbench toolbar could not be displayed. Showing the Classic toolbar instead.'
        );
    });
});
