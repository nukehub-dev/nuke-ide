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
import {
    CLOSED_TOOLBAR_MENU,
    boundedCommandErrorMessage,
    buildKernelPresentation,
    buildMenuEntries,
    buildWorkbenchToolbarViewModel,
    closeToolbarMenu,
    collectMenuActions,
    findMenuControlKeyForAction,
    findToolbarActionByKey,
    handleToolbarMenuKey,
    moveRovingFocusKey,
    openToolbarMenu,
    resolveActiveToolbarKey,
    resolveRovingRecoveryKey,
    resolveRovingTabIndex,
    resolveToolbarLayout,
    resolveToolbarWidthTier,
    toolbarControlKeys
} from './notebook-workbench-toolbar-model';
import type {
    KernelSessionStateLike,
    ToolbarActionDescriptor,
    ToolbarCommandInfo,
    ToolbarCommandLookup,
    ToolbarMenuGroup,
    ToolbarMenuNodeLike,
    WorkbenchToolbarBuildInput,
    WorkbenchToolbarConfig
} from './notebook-workbench-toolbar-model';

const CONFIG: WorkbenchToolbarConfig = {
    stock: {
        selectKernel: 'notebook.selectKernel',
        addCodeCell: 'notebook.add-new-code-cell',
        addMarkdownCell: 'notebook.add-new-markdown-cell',
        executeNotebook: 'notebook.execute',
        clearAllOutputs: 'notebook.clear-all-outputs'
    },
    nuke: {
        outline: 'nuke.notebook.toggleOutline',
        inspect: 'nuke.notebook.toggleInspector',
        runSection: 'nuke.notebook.runSection',
        results: 'nuke.notebook.toggleResults',
        restart: 'nuke.notebook.restart',
        shutdown: 'nuke.notebook.shutdown',
        interrupt: 'nuke.notebook.interrupt'
    },
    labels: {
        toolbar: 'Notebook actions',
        outline: 'Outline',
        outlineTooltip: 'Toggle Notebook Outline',
        inspect: 'Inspect',
        inspectTooltip: 'Toggle notebook inspector',
        code: 'Code',
        codeTooltip: 'Add Code cell',
        codeAccessible: 'Code — Add Code cell',
        markdown: 'Text',
        markdownTooltip: 'Add Markdown cell',
        markdownAccessible: 'Text — Add Markdown cell',
        add: 'Add',
        runAll: 'Run All',
        runSection: 'Run Section',
        runSectionTooltip: 'Run Notebook Section',
        interrupt: 'Interrupt',
        interruptTooltip: 'Interrupt Notebook',
        more: 'More',
        actions: 'Actions',
        selectKernel: 'Select Kernel',
        results: 'Results',
        resultsTooltip: 'Toggle Notebook Results',
        clearAllOutputs: 'Clear All Outputs',
        restart: 'Restart Notebook Kernel',
        shutdown: 'Shutdown Notebook Session'
    },
    icons: {
        outline: 'codicon codicon-list-tree',
        inspect: 'codicon codicon-layout-sidebar-right',
        runAll: 'codicon codicon-play',
        runSection: 'codicon codicon-run',
        results: 'codicon codicon-nuke-notebook-results',
        restart: 'codicon codicon-debug-restart',
        shutdown: 'codicon codicon-debug-disconnect',
        interrupt: 'codicon codicon-debug-stop',
        selectKernel: 'codicon codicon-server-environment',
        add: 'codicon codicon-add',
        more: 'codicon codicon-ellipsis',
        actions: 'codicon codicon-ellipsis',
        chevronDown: 'codicon codicon-chevron-down'
    }
};

const ALL_COMMANDS: readonly string[] = [
    CONFIG.stock.selectKernel,
    CONFIG.stock.addCodeCell,
    CONFIG.stock.addMarkdownCell,
    CONFIG.stock.executeNotebook,
    CONFIG.stock.clearAllOutputs,
    CONFIG.nuke.outline,
    CONFIG.nuke.inspect,
    CONFIG.nuke.runSection,
    CONFIG.nuke.results,
    CONFIG.nuke.restart,
    CONFIG.nuke.shutdown,
    CONFIG.nuke.interrupt
];

function makeRegistry(
    commands: readonly string[] = ALL_COMMANDS,
    isEnabled?: (id: string, ...args: unknown[]) => boolean
): ToolbarCommandLookup {
    const map = new Map<string, ToolbarCommandInfo>(commands.map((id) => [id, { id, label: id }]));
    return {
        getCommand: (id) => map.get(id),
        ...(isEnabled ? { isEnabled } : {})
    };
}

function commandNode(
    commandId: string,
    label: string,
    options?: {
        readonly icon?: string;
        readonly visible?: boolean;
        readonly enabled?: boolean;
        readonly when?: string;
    }
): ToolbarMenuNodeLike {
    const run = vi.fn(async () => undefined);
    return {
        id: commandId,
        label,
        ...(options?.icon ? { icon: options.icon } : {}),
        ...(options?.when ? { when: options.when } : {}),
        isVisible: () => options?.visible !== false,
        isEnabled: () => options?.enabled !== false,
        run
    };
}

function groupNode(id: string, children: readonly ToolbarMenuNodeLike[], options?: { readonly visible?: boolean }): ToolbarMenuNodeLike {
    return {
        id,
        children,
        isVisible: () => options?.visible !== false
    };
}

function baseMenu(
    extraAdd: readonly ToolbarMenuNodeLike[] = [],
    extraExecution: readonly ToolbarMenuNodeLike[] = []
): ToolbarMenuNodeLike[] {
    return [
        groupNode('cell-add-group', [
            commandNode(CONFIG.stock.addCodeCell, 'Code', { icon: 'codicon codicon-add' }),
            commandNode(CONFIG.stock.addMarkdownCell, 'Markdown', { icon: 'codicon codicon-add' }),
            ...extraAdd
        ]),
        groupNode('cell-execution-group', [
            commandNode(CONFIG.stock.executeNotebook, 'Run All', { icon: 'codicon codicon-run-all' }),
            commandNode(CONFIG.stock.clearAllOutputs, 'Clear All Outputs', { icon: 'codicon codicon-clear-all' }),
            ...extraExecution
        ])
    ];
}

function buildInput(overrides?: Partial<WorkbenchToolbarBuildInput>): WorkbenchToolbarBuildInput {
    return {
        config: CONFIG,
        menuPath: ['notebook', 'toolbar'],
        menuChildren: baseMenu(),
        contextMatcher: { match: () => true },
        editorNode: {},
        notebookUri: { uri: 'notebook' },
        selectKernelModel: { model: 'notebook' },
        commandRegistry: makeRegistry(),
        ...overrides
    };
}

function controlLabels(input: WorkbenchToolbarBuildInput): string[] {
    const vm = buildWorkbenchToolbarViewModel(input);
    return vm.controls.map((control) => {
        if (control.type === 'action') {
            return control.action.label;
        }
        if (control.type === 'kernel') {
            return 'KERNEL';
        }
        return control.label;
    });
}

function allMenuLabels(groups: readonly ToolbarMenuGroup[]): string[] {
    return collectMenuActions(groups).map((action) => action.label);
}

describe('responsive width policy', () => {
    it('maps container widths to tiers with a wide default for unknown width', () => {
        expect(resolveToolbarWidthTier(undefined)).toBe('wide');
        expect(resolveToolbarWidthTier(Number.NaN)).toBe('wide');
        expect(resolveToolbarWidthTier(1200)).toBe('wide');
        expect(resolveToolbarWidthTier(900)).toBe('wide');
        expect(resolveToolbarWidthTier(899)).toBe('medium');
        expect(resolveToolbarWidthTier(760)).toBe('medium');
        expect(resolveToolbarWidthTier(759)).toBe('compact');
        expect(resolveToolbarWidthTier(480)).toBe('compact');
        expect(resolveToolbarWidthTier(479)).toBe('narrow');
        expect(resolveToolbarWidthTier(320)).toBe('narrow');
        expect(resolveToolbarWidthTier(319)).toBe('iconic');
        expect(resolveToolbarWidthTier(240)).toBe('iconic');
        expect(resolveToolbarWidthTier(239)).toBe('minimal');
        expect(resolveToolbarWidthTier(0)).toBe('minimal');
    });

    it('shows the full command set at wide widths', () => {
        const layout = resolveToolbarLayout(1200);
        expect(layout.tier).toBe('wide');
        expect(layout).toMatchObject({
            singleActionsMenu: false,
            showOutline: true,
            showInspect: true,
            showInsertionButtons: true,
            showAddMenu: false,
            showRun: true,
            runDisplay: 'label',
            showRunSection: true,
            runSectionDisplay: 'label',
            showKernel: true,
            kernelDisplay: 'named',
            showMore: true,
            moreDisplay: 'label',
            overflow: { outline: false, inspect: false, results: false, runSection: false, insertion: false }
        });
    });

    it('collapses insertion into Add and hides secondary labels at medium widths', () => {
        const layout = resolveToolbarLayout(820);
        expect(layout.tier).toBe('medium');
        expect(layout.showInsertionButtons).toBe(false);
        expect(layout.showAddMenu).toBe(true);
        expect(layout.showOutline).toBe(true);
        expect(layout.showInspect).toBe(true);
        expect(layout.kernelDisplay).toBe('compact');
        expect(layout.runSectionDisplay).toBe('icon');
        expect(layout.moreDisplay).toBe('icon');
        expect(layout.overflow).toEqual({ outline: false, inspect: false, results: false, runSection: false, insertion: false });
    });

    it('moves secondary items into More at compact widths while keeping Run, kernel and More direct', () => {
        const layout = resolveToolbarLayout(600);
        expect(layout.tier).toBe('compact');
        expect(layout.showAddMenu).toBe(false);
        expect(layout.showOutline).toBe(false);
        expect(layout.showInspect).toBe(false);
        expect(layout.showRunSection).toBe(false);
        expect(layout.showRun).toBe(true);
        expect(layout.runDisplay).toBe('label');
        expect(layout.kernelDisplay).toBe('abbreviated');
        expect(layout.moreDisplay).toBe('label');
        expect(layout.overflow).toEqual({ outline: true, inspect: true, results: true, runSection: true, insertion: true });
    });

    it('keeps Run, kernel, More and full overflow at narrow widths (~422px)', () => {
        const layout = resolveToolbarLayout(422);
        expect(layout.tier).toBe('narrow');
        expect(layout.showAddMenu).toBe(false);
        expect(layout.showRun).toBe(true);
        expect(layout.runDisplay).toBe('label');
        expect(layout.showRunSection).toBe(false);
        expect(layout.moreDisplay).toBe('label');
        expect(layout.kernelDisplay).toBe('abbreviated');
        expect(layout.overflow).toEqual({ outline: true, inspect: true, results: true, runSection: true, insertion: true });
    });

    it('keeps only icon Run, Kernel and More plus overflow at iconic widths (~262px)', () => {
        const layout = resolveToolbarLayout(262);
        expect(layout.tier).toBe('iconic');
        expect(layout.runDisplay).toBe('icon');
        expect(layout.kernelDisplay).toBe('icon');
        expect(layout.moreDisplay).toBe('icon');
        expect(layout.showRunSection).toBe(false);
        expect(layout.overflow).toEqual({ outline: true, inspect: true, results: true, runSection: true, insertion: true });
    });

    it('falls back to one labelled Actions menu below the iconic width', () => {
        const layout = resolveToolbarLayout(200);
        expect(layout.tier).toBe('minimal');
        expect(layout.singleActionsMenu).toBe(true);
        expect(layout.showRun).toBe(false);
        expect(layout.showKernel).toBe(false);
        expect(layout.showMore).toBe(false);
        expect(layout.overflow).toEqual({ outline: true, inspect: true, results: true, runSection: true, insertion: true });
    });
});

describe('roving focus helpers', () => {
    const keys = ['a', 'b', 'c'];

    it('resolves a single tab stop and defaults to the first control', () => {
        expect(resolveActiveToolbarKey(undefined, keys)).toBe('a');
        expect(resolveActiveToolbarKey('b', keys)).toBe('b');
        expect(resolveActiveToolbarKey('missing', keys)).toBe('a');
        expect(resolveActiveToolbarKey('a', [])).toBeUndefined();
        expect(resolveRovingTabIndex(undefined, keys, 'a')).toBe(0);
        expect(resolveRovingTabIndex(undefined, keys, 'b')).toBe(-1);
        expect(resolveRovingTabIndex('b', keys, 'b')).toBe(0);
        expect(resolveRovingTabIndex('b', keys, 'a')).toBe(-1);
    });

    it('moves with Left/Right wrapping and Home/End edges', () => {
        expect(moveRovingFocusKey(keys, 'a', 'ArrowRight')).toBe('b');
        expect(moveRovingFocusKey(keys, 'c', 'ArrowRight')).toBe('a');
        expect(moveRovingFocusKey(keys, 'a', 'ArrowLeft')).toBe('c');
        expect(moveRovingFocusKey(keys, 'c', 'ArrowLeft')).toBe('b');
        expect(moveRovingFocusKey(keys, 'b', 'Home')).toBe('a');
        expect(moveRovingFocusKey(keys, 'a', 'End')).toBe('c');
        expect(moveRovingFocusKey([], undefined, 'ArrowRight')).toBeUndefined();
    });

    it('recovers to the hosting menu trigger when an action moves into overflow', () => {
        expect(resolveRovingRecoveryKey('outline', ['menu:more'], 'menu:more')).toBe('menu:more');
        expect(resolveRovingRecoveryKey('run', ['run', 'menu:more'], 'menu:more')).toBe('run');
        expect(resolveRovingRecoveryKey('gone', ['a', 'b'], 'missing')).toBe('a');
        expect(resolveRovingRecoveryKey('gone', [], 'menu:more')).toBeUndefined();
    });

    it('finds the menu host for an overflowed action key', () => {
        const vm = buildWorkbenchToolbarViewModel(
            buildInput({
                width: 400,
                menuChildren: baseMenu([commandNode('ext.extra', 'Extra Action')])
            })
        );
        expect(findMenuControlKeyForAction(vm.controls, 'nuke:outline')).toBe('menu:more');
        expect(findMenuControlKeyForAction(vm.controls, 'nuke:inspect')).toBe('menu:more');
        expect(findMenuControlKeyForAction(vm.controls, 'nuke:run-section')).toBe('menu:more');
        expect(findMenuControlKeyForAction(vm.controls, 'nuke:results')).toBe('menu:more');
        expect(findToolbarActionByKey(vm, 'nuke:outline')?.label).toBe('Outline');
        expect(findToolbarActionByKey(vm, 'nuke:run-section')?.label).toBe('Run Section');
    });
});

describe('menu groups, separators and keyboard state', () => {
    const action = (key: string, label: string): ToolbarActionDescriptor => ({
        key,
        commandId: key,
        label,
        tooltip: label,
        category: 'unknown',
        groupId: 'g',
        order: 0,
        enabled: true,
        visible: true,
        invocation: { kind: 'command', commandId: key, args: [] }
    });

    it('places separators only between non-empty groups', () => {
        const groups: ToolbarMenuGroup[] = [
            { id: 'empty-start', actions: [] },
            { id: 'g1', actions: [action('a', 'A'), action('b', 'B')] },
            { id: 'empty-middle', actions: [] },
            { id: 'g2', actions: [action('c', 'C')] },
            { id: 'empty-end', actions: [] }
        ];
        const entries = buildMenuEntries(groups);
        expect(entries.map((entry) => (entry.kind === 'separator' ? '|' : entry.action.label))).toEqual(['A', 'B', '|', 'C']);
        expect(entries.filter((entry) => entry.kind === 'item').map((entry) => (entry.kind === 'item' ? entry.actionIndex : -1))).toEqual([
            0, 1, 2
        ]);
        expect(entries[0]?.kind).toBe('item');
        expect(entries[entries.length - 1]?.kind).toBe('item');
        expect(collectMenuActions(groups).map((entry) => entry.label)).toEqual(['A', 'B', 'C']);
        expect(buildMenuEntries([{ id: 'empty', actions: [] }])).toEqual([]);
        expect(buildMenuEntries([{ id: 'solo', actions: [action('x', 'X')] }]).some((entry) => entry.kind === 'separator')).toBe(false);
    });

    it('opens, closes and navigates menu items with wrapping and edges', () => {
        expect(openToolbarMenu(3)).toEqual({ state: { open: true, activeIndex: 0 }, focus: 'item' });
        expect(openToolbarMenu(3, 'last')).toEqual({ state: { open: true, activeIndex: 2 }, focus: 'item' });
        expect(openToolbarMenu(0)).toEqual({ state: CLOSED_TOOLBAR_MENU, focus: 'none' });
        expect(closeToolbarMenu()).toEqual({ state: CLOSED_TOOLBAR_MENU, focus: 'trigger' });
        const open = openToolbarMenu(3).state;
        expect(handleToolbarMenuKey(open, 'ArrowDown', 3)?.state.activeIndex).toBe(1);
        expect(handleToolbarMenuKey({ open: true, activeIndex: 2 }, 'ArrowDown', 3)?.state.activeIndex).toBe(0);
        expect(handleToolbarMenuKey({ open: true, activeIndex: 0 }, 'ArrowUp', 3)?.state.activeIndex).toBe(2);
        expect(handleToolbarMenuKey(open, 'End', 3)?.state.activeIndex).toBe(2);
        expect(handleToolbarMenuKey({ open: true, activeIndex: 2 }, 'Home', 3)?.state.activeIndex).toBe(0);
        expect(handleToolbarMenuKey(open, 'Escape', 3)).toEqual({ state: CLOSED_TOOLBAR_MENU, focus: 'trigger' });
        expect(handleToolbarMenuKey(open, 'Enter', 3)).toBeUndefined();
        expect(handleToolbarMenuKey(CLOSED_TOOLBAR_MENU, 'Escape', 3)).toBeUndefined();
    });
});

describe('kernel and session presentation', () => {
    it('shows Select Kernel without a real selected kernel', () => {
        const presentation = buildKernelPresentation({ selectKernelLabel: 'Select Kernel' });
        expect(presentation).toMatchObject({
            selected: false,
            label: 'Select Kernel',
            status: 'none',
            statusText: '',
            running: false,
            accessibleName: 'Select Kernel',
            tooltip: 'Select Kernel'
        });
    });

    it('reports Ready for a bound kernel with no live session and includes full identity in the tooltip', () => {
        const presentation = buildKernelPresentation({
            selectedKernel: { label: 'Python 3.12', description: 'conda env', detail: '/opt/envs/py' },
            selectKernelLabel: 'Select Kernel'
        });
        expect(presentation).toMatchObject({
            selected: true,
            label: 'Python 3.12',
            status: 'ready',
            statusText: 'Ready',
            showStatusText: false,
            running: false,
            accessibleName: 'Python 3.12, Ready'
        });
        expect(presentation.tooltip).toContain('Python 3.12');
        expect(presentation.tooltip).toContain('conda env');
        expect(presentation.tooltip).toContain('/opt/envs/py');
        expect(presentation.tooltip).toContain('Ready');
        expect(presentation.fullIdentity).toContain('/opt/envs/py');
    });

    it('combines the short target name with the Python version and keeps full identity in the tooltip', () => {
        const presentation = buildKernelPresentation({
            selectedKernel: { label: 'nuke', description: 'Local kernel', detail: '/envs/nuke/bin/python' },
            sessionState: {
                status: 'ready',
                target: { displayName: 'nuke', displayPath: '/envs/nuke/bin/python', pythonVersion: '3.13.1' }
            },
            selectKernelLabel: 'Select Kernel'
        });
        expect(presentation.label).toBe('nuke · Python 3.13');
        expect(presentation.status).toBe('ready');
        expect(presentation.statusText).toBe('Ready');
        expect(presentation.showStatusText).toBe(false);
        expect(presentation.accessibleName).toBe('nuke · Python 3.13, Ready');
        expect(presentation.tooltip).toContain('Python 3.13');
        expect(presentation.tooltip).toContain('/envs/nuke/bin/python');
        expect(presentation.tooltip).toContain('Ready');
        expect(presentation.fullIdentity).toContain('/envs/nuke/bin/python');
    });

    it('reports Ready for a stopped session that still has a bound target', () => {
        const presentation = buildKernelPresentation({
            selectedKernel: { label: 'Python 3.12' },
            sessionState: { status: 'stopped', target: { displayName: 'study-env', displayPath: '/envs/study' } }
        });
        expect(presentation.status).toBe('ready');
        expect(presentation.statusText).toBe('Ready');
        expect(presentation.tooltip).toContain('study-env');
        expect(presentation.tooltip).toContain('/envs/study');
    });

    it('keeps Select Kernel as the label when no kernel is selected even if a target is saved', () => {
        const presentation = buildKernelPresentation({
            sessionState: { status: 'stopped', target: { displayName: 'study-env' } }
        });
        expect(presentation.selected).toBe(false);
        expect(presentation.label).toBe('Select Kernel');
        expect(presentation.statusText).toBe('Ready');
    });

    it('reports starting, queued, running, failed and disconnected states honestly', () => {
        expect(buildKernelPresentation({ selectedKernel: { label: 'Py' }, sessionState: { status: 'starting' } })).toMatchObject({
            status: 'starting',
            statusText: 'Starting',
            running: false
        });
        expect(
            buildKernelPresentation({
                selectedKernel: { label: 'Py' },
                sessionState: { status: 'ready', queuedCellHandles: [1] }
            })
        ).toMatchObject({ status: 'queued', statusText: 'Queued', running: false });
        expect(
            buildKernelPresentation({
                selectedKernel: { label: 'Py' },
                sessionState: { status: 'ready', activeCellHandles: [1] }
            })
        ).toMatchObject({ status: 'running', statusText: 'Running', running: true });
        expect(buildKernelPresentation({ selectedKernel: { label: 'Py' }, sessionState: { status: 'busy' } })).toMatchObject({
            status: 'running',
            statusText: 'Running',
            running: true
        });
        expect(buildKernelPresentation({ selectedKernel: { label: 'Py' }, executionRunning: true })).toMatchObject({
            status: 'running',
            statusText: 'Running',
            running: true
        });
        expect(
            buildKernelPresentation({
                selectedKernel: { label: 'Py' },
                sessionState: { status: 'failed', error: { message: 'boom' } }
            })
        ).toMatchObject({ status: 'failed', statusText: 'Failed', showStatusText: true, running: false });
        expect(buildKernelPresentation({ selectedKernel: { label: 'Py' }, sessionState: { status: 'disconnected' } })).toMatchObject({
            status: 'disconnected',
            statusText: 'Disconnected',
            running: false
        });
        expect(buildKernelPresentation({ selectedKernel: { label: 'Py', connectionState: 1 } })).toMatchObject({
            status: 'disconnected',
            statusText: 'Disconnected'
        });
        expect(buildKernelPresentation({ selectedKernel: { label: 'Py', connectionState: 'disconnected' } })).toMatchObject({
            status: 'disconnected',
            statusText: 'Disconnected'
        });
    });

    it('maps lifecycle states and bounds long identity text', () => {
        const states = [
            ['restarting', 'Restarting'],
            ['interrupting', 'Interrupting'],
            ['shuttingDown', 'Shutting down']
        ] as const;
        for (const [status, text] of states) {
            const presentation = buildKernelPresentation({
                selectedKernel: { label: 'Py' },
                sessionState: { status }
            });
            expect(presentation.statusText).toBe(text);
        }
        const long = buildKernelPresentation({
            selectedKernel: { label: 'Python '.repeat(80), detail: '/very/long/path'.repeat(20) }
        });
        expect(long.tooltip.length).toBeLessThanOrEqual(300);
        expect(long.fullIdentity.length).toBeLessThanOrEqual(260);
    });
});

describe('stock menu retention and workbench view model', () => {
    it('retains known stock groups, labels, order and menu invocation paths', () => {
        const menuChildren = baseMenu();
        const vm = buildWorkbenchToolbarViewModel(buildInput({ width: 1200, menuChildren }));
        expect(controlLabels(buildInput({ width: 1200, menuChildren }))).toEqual([
            'Outline',
            'Text',
            'Code',
            'Run All',
            'Run Section',
            'More',
            'KERNEL',
            'Inspect'
        ]);
        expect(controlLabels(buildInput({ width: 1200, menuChildren }))).not.toContain('Results');
        const runAll = findToolbarActionByKey(vm, 'stock:cell-execution-group/notebook.execute');
        expect(runAll?.label).toBe('Run All');
        expect(runAll?.icon).toBe(CONFIG.icons.runAll);
        expect(runAll?.category).toBe('run-all');
        expect(runAll?.enabled).toBe(true);
        expect(runAll?.invocation.kind).toBe('menu');
        if (runAll?.invocation.kind === 'menu') {
            expect(runAll.invocation.menuPath).toEqual(['notebook', 'toolbar', 'cell-execution-group', CONFIG.stock.executeNotebook]);
            expect(runAll.invocation.uri).toEqual({ uri: 'notebook' });
            expect(typeof runAll.invocation.node.run).toBe('function');
        }
        expect(allMenuLabels(vm.moreGroups)).toEqual([
            'Results',
            'Clear All Outputs',
            'Restart Notebook Kernel',
            'Shutdown Notebook Session',
            'Interrupt'
        ]);
        const outline = findToolbarActionByKey(vm, 'nuke:outline');
        expect(outline?.invocation).toEqual({ kind: 'pane', pane: 'outline' });
        expect(outline?.label).toBe('Outline');
        const inspect = findToolbarActionByKey(vm, 'nuke:inspect');
        expect(inspect?.invocation).toEqual({ kind: 'pane', pane: 'inspector' });
        expect(inspect?.label).toBe('Inspect');
        const markdown = findToolbarActionByKey(vm, 'stock:cell-add-group/notebook.add-new-markdown-cell');
        expect(markdown?.label).toBe('Text');
        expect(markdown?.accessibleName).toBe('Text — Add Markdown cell');
        expect(markdown?.commandId).toBe(CONFIG.stock.addMarkdownCell);
        expect(markdown?.tooltip).toBe('Add Markdown cell');
        const code = findToolbarActionByKey(vm, 'stock:cell-add-group/notebook.add-new-code-cell');
        expect(code?.label).toBe('Code');
        expect(code?.accessibleName).toBe('Code — Add Code cell');
        expect(code?.tooltip).toBe('Add Code cell');
        const runSection = findToolbarActionByKey(vm, 'nuke:run-section');
        expect(runSection?.invocation).toEqual({
            kind: 'command',
            commandId: CONFIG.nuke.runSection,
            args: []
        });
        const results = findToolbarActionByKey(vm, 'nuke:results');
        expect(results?.invocation).toEqual({
            kind: 'command',
            commandId: CONFIG.nuke.results,
            args: []
        });
        const kernel = findToolbarActionByKey(vm, 'select-kernel');
        expect(kernel?.label).toBe('Select Kernel');
        expect(kernel?.invocation).toEqual({
            kind: 'command',
            commandId: CONFIG.stock.selectKernel,
            args: [{ model: 'notebook' }]
        });
    });

    it('marks pane toggles active from layout visibility and never invokes global commands', () => {
        const vm = buildWorkbenchToolbarViewModel(buildInput({ width: 1200, outlineVisible: true, inspectorVisible: false }));
        expect(findToolbarActionByKey(vm, 'nuke:outline')?.checked).toBe(true);
        expect(findToolbarActionByKey(vm, 'nuke:inspect')?.checked).toBe(false);
        expect(findToolbarActionByKey(vm, 'nuke:outline')?.invocation).toEqual({ kind: 'pane', pane: 'outline' });
        expect(findToolbarActionByKey(vm, 'nuke:inspect')?.invocation).toEqual({ kind: 'pane', pane: 'inspector' });

        const narrow = buildWorkbenchToolbarViewModel(buildInput({ width: 600, outlineVisible: true, inspectorVisible: true }));
        expect(narrow.controls.some((control) => control.type === 'action' && control.action.key === 'nuke:outline')).toBe(false);
        expect(allMenuLabels(narrow.moreGroups)).toContain('Outline');
        expect(allMenuLabels(narrow.moreGroups)).toContain('Inspect');
        expect(findToolbarActionByKey(narrow, 'nuke:outline')?.checked).toBe(true);
        expect(findToolbarActionByKey(narrow, 'nuke:inspect')?.checked).toBe(true);
    });

    it('retains unknown visible stock actions in More with group boundaries and separators', () => {
        const extraAdd = commandNode('ext.add-raw', 'Add Raw Cell');
        const extraExecution = commandNode('ext.restart-stock', 'Stock Restart');
        const invisible = commandNode('ext.hidden', 'Hidden Action', { visible: false });
        const topLevel = commandNode('ext.top', 'Top Action');
        const customGroup = groupNode('custom-group', [commandNode('ext.grouped', 'Grouped Action')]);
        const menuChildren = [...baseMenu([extraAdd], [extraExecution, invisible]), topLevel, customGroup];
        const vm = buildWorkbenchToolbarViewModel(buildInput({ width: 1200, menuChildren }));
        expect(controlLabels(buildInput({ width: 1200, menuChildren }))).not.toContain('Add Raw Cell');
        expect(allMenuLabels(vm.moreGroups)).not.toContain('Hidden Action');
        expect(allMenuLabels(vm.moreGroups)).toEqual([
            'Results',
            'Add Raw Cell',
            'Clear All Outputs',
            'Stock Restart',
            'Top Action',
            'Grouped Action',
            'Restart Notebook Kernel',
            'Shutdown Notebook Session',
            'Interrupt'
        ]);
        expect(vm.moreGroups.map((group) => group.id)).toEqual([
            'more:views',
            'stock:cell-add-group',
            'stock:cell-execution-group',
            'stock:top-level',
            'stock:custom-group',
            'nuke:lifecycle'
        ]);
        const entries = buildMenuEntries(vm.moreGroups);
        expect(entries.filter((entry) => entry.kind === 'separator')).toHaveLength(vm.moreGroups.length - 1);
        expect(entries[0]?.kind).toBe('item');
        expect(entries[entries.length - 1]?.kind).toBe('item');
        for (let index = 0; index < entries.length; index++) {
            if (entries[index]?.kind !== 'separator') {
                continue;
            }
            expect(index).toBeGreaterThan(0);
            expect(index).toBeLessThan(entries.length - 1);
            expect(entries[index - 1]?.kind).toBe('item');
            expect(entries[index + 1]?.kind).toBe('item');
        }
    });

    it('keeps disabled stock actions visible with a human disabled reason', () => {
        const disabledExecution = commandNode(CONFIG.stock.executeNotebook, 'Run All', { enabled: false });
        const menuChildren = [
            groupNode('cell-add-group', [
                commandNode(CONFIG.stock.addCodeCell, 'Code'),
                commandNode(CONFIG.stock.addMarkdownCell, 'Markdown')
            ]),
            groupNode('cell-execution-group', [disabledExecution, commandNode(CONFIG.stock.clearAllOutputs, 'Clear All Outputs')])
        ];
        const vm = buildWorkbenchToolbarViewModel(buildInput({ width: 1200, menuChildren }));
        const runAll = findToolbarActionByKey(vm, 'stock:cell-execution-group/notebook.execute');
        expect(runAll?.enabled).toBe(false);
        expect(runAll?.disabledReason).toBeTruthy();
        expect(runAll?.disabledReason).not.toContain('undefined');
        const readOnly = buildWorkbenchToolbarViewModel(buildInput({ width: 1200, menuChildren, readOnly: true }));
        expect(findToolbarActionByKey(readOnly, 'stock:cell-execution-group/notebook.execute')?.disabledReason).toBe(
            'This notebook is read-only.'
        );
    });

    it('exposes registered Nuke command actions and keeps embedded pane toggles available', () => {
        const missingCommands = [
            CONFIG.nuke.outline,
            CONFIG.nuke.inspect,
            CONFIG.nuke.runSection,
            CONFIG.nuke.results,
            CONFIG.nuke.restart,
            CONFIG.nuke.shutdown,
            CONFIG.nuke.interrupt
        ];
        const registry = makeRegistry(ALL_COMMANDS.filter((id) => !missingCommands.includes(id)));
        const vm = buildWorkbenchToolbarViewModel(buildInput({ width: 1200, commandRegistry: registry }));
        expect(findToolbarActionByKey(vm, 'nuke:outline')?.invocation).toEqual({ kind: 'pane', pane: 'outline' });
        expect(findToolbarActionByKey(vm, 'nuke:inspect')?.invocation).toEqual({ kind: 'pane', pane: 'inspector' });
        expect(findToolbarActionByKey(vm, 'nuke:run-section')).toBeUndefined();
        expect(findToolbarActionByKey(vm, 'nuke:results')).toBeUndefined();
        expect(allMenuLabels(vm.moreGroups)).toEqual(['Clear All Outputs']);
        expect(controlLabels(buildInput({ width: 1200, commandRegistry: registry }))).toEqual([
            'Outline',
            'Text',
            'Code',
            'Run All',
            'More',
            'KERNEL',
            'Inspect'
        ]);

        const nativeOff = buildWorkbenchToolbarViewModel(buildInput({ width: 1200, nativeExecutionEnabled: false }));
        expect(findToolbarActionByKey(nativeOff, 'nuke:run-section')).toBeUndefined();
        expect(findToolbarActionByKey(nativeOff, 'nuke:outline')?.label).toBe('Outline');
        expect(findToolbarActionByKey(nativeOff, 'nuke:inspect')?.label).toBe('Inspect');
        expect(findToolbarActionByKey(nativeOff, 'nuke:results')?.label).toBe('Results');
    });

    it('exposes disabled reasons for Nuke commands and removes Select Kernel when unregistered', () => {
        const registry = makeRegistry(
            ALL_COMMANDS.filter((id) => id !== CONFIG.stock.selectKernel),
            (id) => id !== CONFIG.nuke.results && id !== CONFIG.nuke.runSection
        );
        const vm = buildWorkbenchToolbarViewModel(buildInput({ width: 1200, commandRegistry: registry }));
        expect(findToolbarActionByKey(vm, 'select-kernel')).toBeUndefined();
        const results = findToolbarActionByKey(vm, 'nuke:results');
        expect(results?.enabled).toBe(false);
        expect(results?.disabledReason).toBeTruthy();
        const runSection = findToolbarActionByKey(vm, 'nuke:run-section');
        expect(runSection?.enabled).toBe(false);
        expect(runSection?.disabledReason).toBeTruthy();
        expect(findToolbarActionByKey(vm, 'nuke:outline')?.enabled).toBe(true);
        expect(findToolbarActionByKey(vm, 'nuke:inspect')?.enabled).toBe(true);
        expect(controlLabels(buildInput({ width: 1200, commandRegistry: registry }))).not.toContain('KERNEL');
    });

    it('replaces Run All with Interrupt in the primary slot while running and removes it from More', () => {
        const runningSession: KernelSessionStateLike = { status: 'busy', activeCellHandles: [1] };
        const runningInput = buildInput({ width: 1200, sessionState: runningSession });
        const running = buildWorkbenchToolbarViewModel(runningInput);
        const runningLabels = controlLabels(runningInput);
        expect(runningLabels).toContain('Interrupt');
        expect(runningLabels).not.toContain('Run All');
        expect(running.controls.find((control) => control.type === 'action' && control.variant === 'primary')?.key).toBe('nuke:interrupt');
        expect(allMenuLabels(running.moreGroups)).not.toContain('Interrupt');
        expect(allMenuLabels(running.moreGroups)).not.toContain('Run All');
        const interrupt = findToolbarActionByKey(running, 'nuke:interrupt');
        expect(interrupt?.invocation).toEqual({
            kind: 'command',
            commandId: CONFIG.nuke.interrupt,
            args: []
        });

        const idle = buildWorkbenchToolbarViewModel(buildInput({ width: 1200 }));
        expect(allMenuLabels(idle.moreGroups)).toContain('Interrupt');
        expect(controlLabels(buildInput({ width: 1200 }))).toContain('Run All');
        expect(idle.controls.find((control) => control.type === 'action' && control.variant === 'primary')?.key).toBe(
            'stock:cell-execution-group/notebook.execute'
        );
    });

    it('hides Run All while running when no live interrupt command exists', () => {
        const registry = makeRegistry(ALL_COMMANDS.filter((id) => id !== CONFIG.nuke.interrupt));
        const input = buildInput({
            width: 1200,
            commandRegistry: registry,
            sessionState: { status: 'busy' }
        });
        const labels = controlLabels(input);
        expect(labels).not.toContain('Run All');
        expect(labels).not.toContain('Interrupt');
        const vm = buildWorkbenchToolbarViewModel(input);
        expect(allMenuLabels(vm.moreGroups)).not.toContain('Interrupt');
    });

    it('moves secondary actions into More as width shrinks while keeping direct Run, kernel and More', () => {
        const expectedMoreLabels = [
            'Outline',
            'Inspect',
            'Results',
            'Run Section',
            'Text',
            'Code',
            'Extra Action',
            'Clear All Outputs',
            'Restart Notebook Kernel',
            'Shutdown Notebook Session',
            'Interrupt'
        ];
        const expectedMoreGroupIds = [
            'more:views',
            'more:execution',
            'stock:cell-add-group',
            'stock:cell-execution-group',
            'nuke:lifecycle'
        ];
        for (const width of [600, 480, 422, 320, 262]) {
            const input = buildInput({ width, menuChildren: baseMenu([commandNode('ext.extra', 'Extra Action')]) });
            const vm = buildWorkbenchToolbarViewModel(input);
            expect(controlLabels(input), `width ${width}`).toEqual(['Run All', 'More', 'KERNEL']);
            expect(vm.controls.some((control) => control.type === 'menu' && control.menuKind === 'add')).toBe(false);
            expect(allMenuLabels(vm.moreGroups), `width ${width}`).toEqual(expectedMoreLabels);
            expect(
                vm.moreGroups.map((group) => group.id),
                `width ${width}`
            ).toEqual(expectedMoreGroupIds);
            expect(
                vm.moreGroups.find((group) => group.id === 'stock:cell-add-group')?.actions.map((action) => action.label),
                `width ${width}`
            ).toEqual(['Text', 'Code', 'Extra Action']);
            expect(buildMenuEntries(vm.moreGroups).filter((entry) => entry.kind === 'separator')).toHaveLength(vm.moreGroups.length - 1);
        }

        const iconicInput = buildInput({ width: 262, menuChildren: baseMenu([commandNode('ext.extra', 'Extra Action')]) });
        const iconic = buildWorkbenchToolbarViewModel(iconicInput);
        const iconicRun = iconic.controls.find((control) => control.type === 'action' && control.variant === 'primary');
        expect(iconicRun?.type === 'action' && iconicRun.display).toBe('icon');
        const iconicKernel = iconic.controls.find((control) => control.type === 'kernel');
        expect(iconicKernel?.type === 'kernel' && iconicKernel.display).toBe('icon');
        const iconicMore = iconic.controls.find((control) => control.type === 'menu');
        expect(iconicMore?.type === 'menu' && iconicMore.display).toBe('icon');
        expect(toolbarControlKeys(iconic)).toEqual(['stock:cell-execution-group/notebook.execute', 'menu:more', 'select-kernel']);

        const narrowInput = buildInput({ width: 422, menuChildren: baseMenu([commandNode('ext.extra', 'Extra Action')]) });
        const narrow = buildWorkbenchToolbarViewModel(narrowInput);
        const narrowRun = narrow.controls.find((control) => control.type === 'action' && control.variant === 'primary');
        expect(narrowRun?.type === 'action' && narrowRun.display).toBe('label');
        const narrowKernel = narrow.controls.find((control) => control.type === 'kernel');
        expect(narrowKernel?.type === 'kernel' && narrowKernel.display).toBe('abbreviated');
        const narrowMore = narrow.controls.find((control) => control.type === 'menu');
        expect(narrowMore?.type === 'menu' && narrowMore.display).toBe('label');
    });

    it('exposes a single labelled Actions menu containing every live action at extreme narrow width', () => {
        const input = buildInput({ width: 200, menuChildren: baseMenu([commandNode('ext.extra', 'Extra Action')]) });
        const vm = buildWorkbenchToolbarViewModel(input);
        expect(vm.controls).toHaveLength(1);
        const actionsControl = vm.controls[0];
        expect(actionsControl?.type).toBe('menu');
        if (actionsControl?.type === 'menu') {
            expect(actionsControl.label).toBe('Actions');
            expect(actionsControl.menuKind).toBe('actions');
            expect(allMenuLabels(actionsControl.groups)).toEqual([
                'Text',
                'Code',
                'Run All',
                'Run Section',
                'Select Kernel',
                'Outline',
                'Inspect',
                'Results',
                'Extra Action',
                'Clear All Outputs',
                'Restart Notebook Kernel',
                'Shutdown Notebook Session',
                'Interrupt'
            ]);
            expect(findMenuControlKeyForAction(vm.controls, 'nuke:inspect')).toBe('menu:actions');
            const entries = buildMenuEntries(actionsControl.groups);
            expect(entries.filter((entry) => entry.kind === 'separator')).toHaveLength(actionsControl.groups.length - 1);
            expect(entries[0]?.kind).toBe('item');
            expect(entries[entries.length - 1]?.kind).toBe('item');
        }
        const singleKeys = collectMenuActions(vm.singleActionsGroups).map((action) => action.key);
        expect(new Set(singleKeys).size).toBe(singleKeys.length);
    });

    it('shows selected kernel status and running state from session data', () => {
        const vm = buildWorkbenchToolbarViewModel(
            buildInput({
                width: 1200,
                selectedKernel: { label: 'study-py', description: 'conda', detail: '/envs/study' },
                sessionState: { status: 'failed', target: { displayName: 'study-py' } }
            })
        );
        const kernelControl = vm.controls.find((control) => control.type === 'kernel');
        expect(kernelControl?.type).toBe('kernel');
        if (kernelControl?.type === 'kernel') {
            expect(kernelControl.presentation.statusText).toBe('Failed');
            expect(kernelControl.presentation.selected).toBe(true);
            expect(kernelControl.presentation.label).toBe('study-py');
            expect(kernelControl.display).toBe('named');
        }
        expect(findToolbarActionByKey(vm, 'select-kernel')?.label).toBe('study-py');
    });

    it('bounds command failure messages without exposing unbounded text', () => {
        expect(boundedCommandErrorMessage('Run All', new Error('   boom\n exploded   '))).toBe('Run All failed: boom exploded.');
        expect(boundedCommandErrorMessage('Run All', undefined)).toBe('Run All failed.');
        const long = boundedCommandErrorMessage('Run All', 'x'.repeat(1000));
        expect(long.length).toBeLessThanOrEqual(300);
        expect(long.endsWith('...')).toBe(true);
    });
});
