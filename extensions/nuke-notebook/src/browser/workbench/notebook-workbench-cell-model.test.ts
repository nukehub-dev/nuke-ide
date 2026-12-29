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

import { describe, expect, it } from 'vitest';
import { CellEditType, CellKind } from '@theia/notebook/lib/common';
import type {
    CellData,
    CellOutput,
    NotebookCellCollapseState,
    NotebookCellInternalMetadata,
    NotebookCellMetadata
} from '@theia/notebook/lib/common';
import type { NotebookCellModel } from '@theia/notebook/lib/browser/view-model/notebook-cell-model';
import type { NotebookModel } from '@theia/notebook/lib/browser/view-model/notebook-model';
import {
    CLOSED_CELL_MENU,
    WORKBENCH_CELL_ALREADY_CODE_REASON,
    WORKBENCH_CELL_ALREADY_MARKDOWN_REASON,
    WORKBENCH_CELL_CONVERT_ATTACHMENTS_REASON,
    WORKBENCH_CELL_CONVERT_OUTPUTS_REASON,
    WORKBENCH_CELL_LABELS,
    WORKBENCH_CELL_MISSING_REASON,
    WORKBENCH_CELL_MOVE_DOWN_REASON,
    WORKBENCH_CELL_MOVE_UP_REASON,
    WORKBENCH_CELL_OPERATION_IDS,
    WORKBENCH_CELL_READ_ONLY_REASON,
    WORKBENCH_CELL_UNAVAILABLE_REASON,
    WORKBENCH_CELL_UNSUPPORTED_REASON,
    buildCellToolbarLayout,
    buildWorkbenchCellMenu,
    buildWorkbenchInsertMenu,
    cellToolbarTabIndex,
    closeCellMenu,
    convertCell,
    duplicateCell,
    generateUniqueCellId,
    handleCellMenuKey,
    insertCellRelative,
    mapStockCellMenuEntry,
    moveCell,
    moveCellToolbarFocus,
    openCellMenu,
    resolveCellToolbarActiveKey,
    setCellTags
} from './notebook-workbench-cell-model';

class FakeCell {
    readonly handle: number;
    cellKind: number;
    language: string;
    source: string;
    outputs: CellOutput[];
    metadata: NotebookCellMetadata;
    internalMetadata: NotebookCellInternalMetadata;
    collapseState?: NotebookCellCollapseState;

    constructor(handle: number, data: Partial<CellData>) {
        this.handle = handle;
        this.cellKind = data.cellKind ?? CellKind.Code;
        this.language = data.language ?? 'python';
        this.source = data.source ?? '';
        this.outputs = [...(data.outputs ?? [])];
        this.metadata = data.metadata ?? {};
        this.internalMetadata = { ...(data.internalMetadata ?? {}) };
        this.collapseState = data.collapseState;
    }

    get text(): string {
        return this.source;
    }

    getData(): CellData {
        return {
            cellKind: this.cellKind,
            language: this.language,
            source: this.source,
            outputs: this.outputs,
            metadata: this.metadata,
            internalMetadata: this.internalMetadata,
            collapseState: this.collapseState
        };
    }
}

interface RecordedEdit {
    readonly edits: unknown[];
    readonly computeUndoRedo: boolean;
}

class FakeNotebookModel {
    readOnly: boolean;
    metadata: Record<string, unknown>;
    cells: FakeCell[];
    nextHandle = 100;
    recordedEdits: RecordedEdit[] = [];
    undoStack: CellData[][] = [];

    constructor(cells: FakeCell[], options: { readonly readOnly?: boolean; readonly metadata?: Record<string, unknown> } = {}) {
        this.cells = cells;
        this.readOnly = options.readOnly ?? false;
        this.metadata = options.metadata ?? { nbformat: 4, nbformat_minor: 5 };
    }

    applyEdits(edits: any[], computeUndoRedo: boolean): void {
        this.recordedEdits.push({ edits, computeUndoRedo });
        if (computeUndoRedo) {
            this.undoStack.push(this.cells.map((cell) => cell.getData()));
        }
        for (const edit of edits) {
            if (edit.editType === CellEditType.Replace) {
                const created = (edit.cells as CellData[]).map((data) => new FakeCell(this.nextHandle++, data));
                this.cells.splice(edit.index, edit.count, ...created);
            } else if (edit.editType === CellEditType.Move) {
                const moved = this.cells.splice(edit.index, edit.length);
                this.cells.splice(edit.newIdx, 0, ...moved);
            }
        }
    }

    undo(): void {
        const previous = this.undoStack.pop();
        if (!previous) {
            return;
        }
        this.cells = previous.map((data) => new FakeCell(this.nextHandle++, data));
    }
}

function asModel(model: FakeNotebookModel): NotebookModel {
    return model as unknown as NotebookModel;
}

function asCell(cell: FakeCell): NotebookCellModel {
    return cell as unknown as NotebookCellModel;
}

function firstEdit<T = any>(model: FakeNotebookModel): T {
    expect(model.recordedEdits).toHaveLength(1);
    expect(model.recordedEdits[0].computeUndoRedo).toBe(true);
    expect(model.recordedEdits[0].edits).toHaveLength(1);
    return model.recordedEdits[0].edits[0] as T;
}

describe('workbench cell stock menu mapping', () => {
    it('preserves label, icon, menu path, toggled state and source node for stock commands', () => {
        const source = { id: 'notebook.cell.delete' };
        const descriptor = mapStockCellMenuEntry({
            id: 'notebook.cell.delete',
            label: 'Delete Cell',
            icon: 'codicon codicon-trash',
            kind: 'command',
            menuPath: ['notebook-cell-actions-menu', 'notebook.cell.delete'],
            enabled: true,
            toggled: true,
            source
        });
        expect(descriptor).toMatchObject({
            key: 'stock-command:notebook.cell.delete',
            id: 'notebook.cell.delete',
            label: 'Delete Cell',
            accessibleName: 'Delete Cell',
            tooltip: 'Delete Cell',
            icon: 'codicon codicon-trash',
            kind: 'stock-command',
            enabled: true,
            toggled: true,
            menuPath: ['notebook-cell-actions-menu', 'notebook.cell.delete'],
            source
        });
    });

    it('falls back to the command id when the stock label is empty', () => {
        const descriptor = mapStockCellMenuEntry({
            id: 'contributed.command',
            label: '   ',
            kind: 'command',
            menuPath: ['notebook-cell-actions-menu', 'contributed.command'],
            enabled: true
        });
        expect(descriptor.label).toBe('contributed.command');
        expect(descriptor.accessibleName).toBe('contributed.command');
    });

    it('keeps submenus and unknown items visible with disabled reasons', () => {
        const submenuSource = { id: 'more', label: 'More', children: [] };
        const submenu = mapStockCellMenuEntry({
            id: 'more',
            label: 'More',
            icon: 'codicon codicon-ellipsis',
            kind: 'submenu',
            menuPath: ['notebook-cell-actions-menu', 'more'],
            enabled: true,
            source: submenuSource
        });
        expect(submenu.kind).toBe('stock-submenu');
        expect(submenu.enabled).toBe(true);
        expect(submenu.source).toBe(submenuSource);

        const unknown = mapStockCellMenuEntry({
            id: 'third.party',
            label: 'Third Party',
            kind: 'unknown',
            menuPath: ['notebook-cell-actions-menu', 'third.party'],
            enabled: true
        });
        expect(unknown.kind).toBe('stock-unknown');
        expect(unknown.enabled).toBe(false);
        expect(unknown.disabledReason).toBe(WORKBENCH_CELL_UNSUPPORTED_REASON);
        expect(unknown.tooltip).toContain(WORKBENCH_CELL_UNSUPPORTED_REASON);

        const disabled = mapStockCellMenuEntry({
            id: 'notebook.cell.split',
            label: 'Split Cell',
            kind: 'command',
            menuPath: ['notebook-cell-actions-menu', 'notebook.cell.split'],
            enabled: false
        });
        expect(disabled.enabled).toBe(false);
        expect(disabled.disabledReason).toBe(WORKBENCH_CELL_UNAVAILABLE_REASON);
        expect(disabled.tooltip).toContain(WORKBENCH_CELL_UNAVAILABLE_REASON);

        const readOnly = mapStockCellMenuEntry({
            id: 'notebook.cell.delete',
            label: 'Delete Cell',
            kind: 'command',
            menuPath: ['notebook-cell-actions-menu', 'notebook.cell.delete'],
            enabled: false,
            readOnly: true
        });
        expect(readOnly.disabledReason).toBe(WORKBENCH_CELL_READ_ONLY_REASON);
    });
});

describe('workbench insertion menu', () => {
    const commandIds = {
        codeAbove: 'notebook.cell.insertCodeCellAboveAndFocusContainer',
        codeBelow: 'notebook.cell.insertCodeCellBelowAndFocusContainer',
        markdownAbove: 'notebook.cell.insertMarkdownCellAbove',
        markdownBelow: 'notebook.cell.insertMarkdownCellBelow'
    };

    it('is omitted when the model is read-only or no stock command exists', () => {
        expect(
            buildWorkbenchInsertMenu({
                readOnly: true,
                commandIds,
                availability: { codeAbove: true, codeBelow: true, markdownAbove: true, markdownBelow: true }
            })
        ).toBeUndefined();
        expect(
            buildWorkbenchInsertMenu({
                readOnly: false,
                commandIds,
                availability: { codeAbove: false, codeBelow: false, markdownAbove: false, markdownBelow: false }
            })
        ).toBeUndefined();
        expect(
            buildWorkbenchInsertMenu({
                readOnly: false,
                commandIds: { codeAbove: '', codeBelow: '', markdownAbove: '', markdownBelow: '' },
                availability: { codeAbove: true, codeBelow: true, markdownAbove: true, markdownBelow: true }
            })
        ).toBeUndefined();
    });

    it('includes only available stock insertion commands in stable order', () => {
        const menu = buildWorkbenchInsertMenu({
            readOnly: false,
            commandIds,
            availability: { codeAbove: true, codeBelow: false, markdownAbove: true, markdownBelow: true }
        });
        expect(menu).toMatchObject({
            key: 'workbench-menu:insert',
            id: 'insert',
            label: WORKBENCH_CELL_LABELS.insert,
            accessibleName: WORKBENCH_CELL_LABELS.insert,
            icon: 'codicon codicon-add',
            kind: 'workbench-menu',
            enabled: true,
            menuKey: 'insert'
        });
        expect(menu?.items?.map((item) => [item.id, item.label, item.kind, item.enabled])).toEqual([
            [commandIds.codeAbove, WORKBENCH_CELL_LABELS.insertCodeAbove, 'workbench-command', true],
            [commandIds.markdownAbove, WORKBENCH_CELL_LABELS.insertMarkdownAbove, 'workbench-command', true],
            [commandIds.markdownBelow, WORKBENCH_CELL_LABELS.insertMarkdownBelow, 'workbench-command', true]
        ]);
    });
});

describe('workbench cell menu', () => {
    it('exposes move, duplicate and convert actions with boundary disabled reasons', () => {
        const first = buildWorkbenchCellMenu({
            readOnly: false,
            cellExists: true,
            cellIndex: 0,
            cellCount: 3,
            cellKind: CellKind.Code
        });
        expect(first).toMatchObject({
            key: 'workbench-menu:cell',
            id: 'cell',
            label: WORKBENCH_CELL_LABELS.cell,
            icon: 'codicon codicon-list-flat',
            kind: 'workbench-menu',
            menuKey: 'cell'
        });
        const firstItems = Object.fromEntries((first.items ?? []).map((item) => [item.id, item]));
        expect(firstItems[WORKBENCH_CELL_OPERATION_IDS.moveUp]).toMatchObject({
            label: WORKBENCH_CELL_LABELS.moveUp,
            kind: 'workbench-operation',
            enabled: false,
            disabledReason: WORKBENCH_CELL_MOVE_UP_REASON
        });
        expect(firstItems[WORKBENCH_CELL_OPERATION_IDS.moveDown].enabled).toBe(true);
        expect(firstItems[WORKBENCH_CELL_OPERATION_IDS.duplicate].enabled).toBe(true);
        expect(firstItems[WORKBENCH_CELL_OPERATION_IDS.convertToCode]).toMatchObject({
            enabled: false,
            disabledReason: WORKBENCH_CELL_ALREADY_CODE_REASON
        });
        expect(firstItems[WORKBENCH_CELL_OPERATION_IDS.convertToMarkdown].enabled).toBe(true);

        const lastMarkdown = buildWorkbenchCellMenu({
            readOnly: false,
            cellExists: true,
            cellIndex: 2,
            cellCount: 3,
            cellKind: CellKind.Markup
        });
        const lastItems = Object.fromEntries((lastMarkdown.items ?? []).map((item) => [item.id, item]));
        expect(lastItems[WORKBENCH_CELL_OPERATION_IDS.moveUp].enabled).toBe(true);
        expect(lastItems[WORKBENCH_CELL_OPERATION_IDS.moveDown]).toMatchObject({
            enabled: false,
            disabledReason: WORKBENCH_CELL_MOVE_DOWN_REASON
        });
        expect(lastItems[WORKBENCH_CELL_OPERATION_IDS.convertToCode].enabled).toBe(true);
        expect(lastItems[WORKBENCH_CELL_OPERATION_IDS.convertToMarkdown]).toMatchObject({
            enabled: false,
            disabledReason: WORKBENCH_CELL_ALREADY_MARKDOWN_REASON
        });
    });

    it('blocks lossy conversions with explicit disabled reasons', () => {
        const markdownWithAttachments = buildWorkbenchCellMenu({
            readOnly: false,
            cellExists: true,
            cellIndex: 0,
            cellCount: 2,
            cellKind: CellKind.Markup,
            hasAttachments: true
        });
        const markdownItems = Object.fromEntries((markdownWithAttachments.items ?? []).map((item) => [item.id, item]));
        expect(markdownItems[WORKBENCH_CELL_OPERATION_IDS.convertToCode]).toMatchObject({
            enabled: false,
            disabledReason: WORKBENCH_CELL_CONVERT_ATTACHMENTS_REASON
        });
        expect(markdownItems[WORKBENCH_CELL_OPERATION_IDS.convertToCode].tooltip).toContain(WORKBENCH_CELL_CONVERT_ATTACHMENTS_REASON);
        expect(markdownItems[WORKBENCH_CELL_OPERATION_IDS.convertToMarkdown]).toMatchObject({
            enabled: false,
            disabledReason: WORKBENCH_CELL_ALREADY_MARKDOWN_REASON
        });

        const codeWithOutputs = buildWorkbenchCellMenu({
            readOnly: false,
            cellExists: true,
            cellIndex: 0,
            cellCount: 2,
            cellKind: CellKind.Code,
            hasOutputs: true
        });
        const codeItems = Object.fromEntries((codeWithOutputs.items ?? []).map((item) => [item.id, item]));
        expect(codeItems[WORKBENCH_CELL_OPERATION_IDS.convertToCode]).toMatchObject({
            enabled: false,
            disabledReason: WORKBENCH_CELL_ALREADY_CODE_REASON
        });
        expect(codeItems[WORKBENCH_CELL_OPERATION_IDS.convertToMarkdown]).toMatchObject({
            enabled: false,
            disabledReason: WORKBENCH_CELL_CONVERT_OUTPUTS_REASON
        });
        expect(codeItems[WORKBENCH_CELL_OPERATION_IDS.convertToMarkdown].tooltip).toContain(WORKBENCH_CELL_CONVERT_OUTPUTS_REASON);

        const codeWithoutOutputs = buildWorkbenchCellMenu({
            readOnly: false,
            cellExists: true,
            cellIndex: 0,
            cellCount: 2,
            cellKind: CellKind.Code,
            hasOutputs: false
        });
        const safeItems = Object.fromEntries((codeWithoutOutputs.items ?? []).map((item) => [item.id, item]));
        expect(safeItems[WORKBENCH_CELL_OPERATION_IDS.convertToMarkdown].enabled).toBe(true);
    });

    it('disables every operation with a read-only or missing-cell reason', () => {
        const readOnly = buildWorkbenchCellMenu({
            readOnly: true,
            cellExists: true,
            cellIndex: 1,
            cellCount: 3,
            cellKind: CellKind.Code
        });
        expect(readOnly.items?.every((item) => !item.enabled && item.disabledReason === WORKBENCH_CELL_READ_ONLY_REASON)).toBe(true);
        expect(readOnly.items?.every((item) => item.tooltip.includes(WORKBENCH_CELL_READ_ONLY_REASON))).toBe(true);

        const missing = buildWorkbenchCellMenu({
            readOnly: false,
            cellExists: false,
            cellIndex: -1,
            cellCount: 3,
            cellKind: CellKind.Code
        });
        expect(missing.items?.every((item) => !item.enabled && item.disabledReason === WORKBENCH_CELL_MISSING_REASON)).toBe(true);
    });

    it('exposes the stock output visibility toggle with dynamic Show/Collapse labels when outputs exist', () => {
        const visible = buildWorkbenchCellMenu({
            readOnly: false,
            cellExists: true,
            cellIndex: 1,
            cellCount: 3,
            cellKind: CellKind.Code,
            canToggleOutputs: true,
            hasOutputs: true,
            outputVisible: true
        });
        const visibleToggle = visible.items?.find((item) => item.id === WORKBENCH_CELL_OPERATION_IDS.toggleOutputs);
        expect(visibleToggle).toMatchObject({
            label: WORKBENCH_CELL_LABELS.collapseOutput,
            accessibleName: WORKBENCH_CELL_LABELS.collapseOutput,
            icon: 'codicon codicon-chevron-down',
            enabled: true,
            kind: 'workbench-operation'
        });

        const collapsed = buildWorkbenchCellMenu({
            readOnly: true,
            cellExists: true,
            cellIndex: 1,
            cellCount: 3,
            cellKind: CellKind.Code,
            canToggleOutputs: true,
            hasOutputs: true,
            outputVisible: false
        });
        const collapsedToggle = collapsed.items?.find((item) => item.id === WORKBENCH_CELL_OPERATION_IDS.toggleOutputs);
        expect(collapsedToggle).toMatchObject({
            label: WORKBENCH_CELL_LABELS.showOutput,
            icon: 'codicon codicon-chevron-up',
            enabled: true
        });

        const noOutputs = buildWorkbenchCellMenu({
            readOnly: false,
            cellExists: true,
            cellIndex: 1,
            cellCount: 3,
            cellKind: CellKind.Code,
            canToggleOutputs: true,
            hasOutputs: false,
            outputVisible: true
        });
        expect(noOutputs.items?.some((item) => item.id === WORKBENCH_CELL_OPERATION_IDS.toggleOutputs)).toBe(false);

        const noCommand = buildWorkbenchCellMenu({
            readOnly: false,
            cellExists: true,
            cellIndex: 1,
            cellCount: 3,
            cellKind: CellKind.Code,
            canToggleOutputs: false,
            hasOutputs: true,
            outputVisible: true
        });
        expect(noCommand.items?.some((item) => item.id === WORKBENCH_CELL_OPERATION_IDS.toggleOutputs)).toBe(false);

        const showInResults = buildWorkbenchCellMenu({
            readOnly: true,
            cellExists: true,
            cellIndex: 1,
            cellCount: 3,
            cellKind: CellKind.Code,
            canShowInResults: true,
            hasOutputs: true
        }).items?.find((item) => item.id === WORKBENCH_CELL_OPERATION_IDS.showInResults);
        expect(showInResults).toMatchObject({
            label: WORKBENCH_CELL_LABELS.showInResults,
            kind: 'workbench-operation',
            enabled: true
        });
        const withoutOutputs = buildWorkbenchCellMenu({
            readOnly: false,
            cellExists: true,
            cellIndex: 1,
            cellCount: 3,
            cellKind: CellKind.Code,
            canShowInResults: true,
            hasOutputs: false
        });
        expect(withoutOutputs.items?.some((item) => item.id === WORKBENCH_CELL_OPERATION_IDS.showInResults)).toBe(false);
    });

    it('exposes a checkable Wrap Code view operation only when wrapping state is supplied', () => {
        const base = {
            readOnly: false,
            cellExists: true,
            cellIndex: 1,
            cellCount: 3,
            cellKind: CellKind.Code
        };
        expect(buildWorkbenchCellMenu(base).items?.some((item) => item.id === WORKBENCH_CELL_OPERATION_IDS.wrapCode)).toBe(false);
        const off = buildWorkbenchCellMenu({ ...base, codeWrapping: false }).items?.find(
            (item) => item.id === WORKBENCH_CELL_OPERATION_IDS.wrapCode
        );
        expect(off).toMatchObject({
            label: WORKBENCH_CELL_LABELS.wrapCode,
            kind: 'workbench-operation',
            enabled: true,
            toggled: false
        });
        const on = buildWorkbenchCellMenu({ ...base, codeWrapping: true }).items?.find(
            (item) => item.id === WORKBENCH_CELL_OPERATION_IDS.wrapCode
        );
        expect(on).toMatchObject({ label: WORKBENCH_CELL_LABELS.wrapCode, toggled: true, enabled: true });
    });
});

describe('workbench cell toolbar layout', () => {
    function stockEntries(count: number) {
        return Array.from({ length: count }, (_, index) =>
            mapStockCellMenuEntry({
                id: `stock-${index}`,
                label: `Stock ${index}`,
                kind: 'command',
                menuPath: ['notebook-cell-actions-menu', `stock-${index}`],
                enabled: true
            })
        );
    }

    const insertMenu = buildWorkbenchInsertMenu({
        readOnly: false,
        commandIds: {
            codeAbove: 'notebook.cell.insertCodeCellAboveAndFocusContainer',
            codeBelow: 'notebook.cell.insertCodeCellBelowAndFocusContainer',
            markdownAbove: 'notebook.cell.insertMarkdownCellAbove',
            markdownBelow: 'notebook.cell.insertMarkdownCellBelow'
        },
        availability: { codeAbove: true, codeBelow: true, markdownAbove: true, markdownBelow: true }
    });
    const cellMenu = buildWorkbenchCellMenu({
        readOnly: false,
        cellExists: true,
        cellIndex: 1,
        cellCount: 3,
        cellKind: CellKind.Code
    });

    it('spills only stock entries into a compact More menu while preserving order and all items', () => {
        const stock = stockEntries(5);
        const layout = buildCellToolbarLayout({ stockEntries: stock, insertMenu, cellMenu });
        expect(layout.inline.map((item) => item.id)).toEqual(['insert', 'stock-0', 'stock-1', 'cell']);
        expect(layout.overflow.map((item) => item.id)).toEqual(['stock-2', 'stock-3', 'stock-4']);
        expect(layout.overflowButton).toMatchObject({
            key: 'workbench-menu:overflow',
            id: 'overflow',
            label: WORKBENCH_CELL_LABELS.more,
            accessibleName: WORKBENCH_CELL_LABELS.more,
            tooltip: WORKBENCH_CELL_LABELS.moreTooltip,
            icon: 'codicon codicon-ellipsis',
            kind: 'workbench-menu',
            enabled: true,
            menuKey: 'overflow'
        });
        expect(layout.overflowButton?.items?.map((item) => item.id)).toEqual(['stock-2', 'stock-3', 'stock-4']);
        const preserved = [...layout.inline.filter((item) => item.kind.startsWith('stock-')), ...layout.overflow].map((item) => item.id);
        expect(preserved).toEqual(stock.map((item) => item.id));
    });

    it('renders no More button when the visible actions fit within the limit', () => {
        const layout = buildCellToolbarLayout({ stockEntries: stockEntries(2), insertMenu, cellMenu });
        expect(layout.inline.map((item) => item.id)).toEqual(['insert', 'stock-0', 'stock-1', 'cell']);
        expect(layout.overflow).toEqual([]);
        expect(layout.overflowButton).toBeUndefined();
    });

    it('fills stock slots when the Insert menu is absent', () => {
        const layout = buildCellToolbarLayout({ stockEntries: stockEntries(5), cellMenu });
        expect(layout.inline.map((item) => item.id)).toEqual(['stock-0', 'stock-1', 'stock-2', 'cell']);
        expect(layout.overflow.map((item) => item.id)).toEqual(['stock-3', 'stock-4']);
        expect(layout.overflowButton).toBeDefined();
    });

    it('never spills workbench menus even with a smaller custom inline limit', () => {
        const stock = stockEntries(3);
        const layout = buildCellToolbarLayout({ stockEntries: stock, insertMenu, cellMenu, inlineLimit: 2 });
        expect(layout.inline.map((item) => item.id)).toEqual(['insert', 'cell']);
        expect(layout.overflow.map((item) => item.id)).toEqual(['stock-0', 'stock-1', 'stock-2']);
        expect(layout.overflowButton?.items?.length).toBe(3);
    });

    it('keeps the overflow trigger accessible name unique when an inline stock entry is also labelled More', () => {
        const more = mapStockCellMenuEntry({
            id: 'more',
            label: 'More',
            kind: 'submenu',
            menuPath: ['notebook-cell-actions-menu', 'more'],
            enabled: true
        });
        const stock = stockEntries(3);
        const layout = buildCellToolbarLayout({
            stockEntries: [stock[0], stock[1], more, stock[2]],
            cellMenu
        });
        expect(layout.inline.map((item) => item.id)).toEqual(['stock-0', 'stock-1', 'stock-2', 'cell']);
        expect(layout.inline.some((item) => item.accessibleName === WORKBENCH_CELL_LABELS.more)).toBe(false);
        expect(layout.overflow.map((item) => item.id)).toEqual(['more']);
        expect(layout.overflowButton?.accessibleName).toBe(WORKBENCH_CELL_LABELS.more);
    });

    it('preserves contributed submenus and unknown entries in overflow', () => {
        const submenu = mapStockCellMenuEntry({
            id: 'more',
            label: 'More',
            kind: 'submenu',
            menuPath: ['notebook-cell-actions-menu', 'more'],
            enabled: true
        });
        const unknown = mapStockCellMenuEntry({
            id: 'third.party',
            label: 'Third Party',
            kind: 'unknown',
            menuPath: ['notebook-cell-actions-menu', 'third.party'],
            enabled: false
        });
        const layout = buildCellToolbarLayout({
            stockEntries: [...stockEntries(3), submenu, unknown],
            insertMenu,
            cellMenu
        });
        expect(layout.inline.map((item) => item.id)).toEqual(['insert', 'stock-0', 'stock-1', 'cell']);
        expect(layout.overflow.map((item) => item.id)).toEqual(['stock-2', 'more', 'third.party']);
        expect(layout.overflow.find((item) => item.id === 'more')?.kind).toBe('stock-submenu');
        expect(layout.overflow.find((item) => item.id === 'third.party')?.kind).toBe('stock-unknown');
    });
});

describe('workbench cell toolbar focus and menu helpers', () => {
    it('resolves a valid roving active key and tab index', () => {
        expect(resolveCellToolbarActiveKey([], 'a')).toBeUndefined();
        expect(resolveCellToolbarActiveKey(['a', 'b'], undefined)).toBe('a');
        expect(resolveCellToolbarActiveKey(['a', 'b'], 'missing')).toBe('a');
        expect(resolveCellToolbarActiveKey(['a', 'b'], 'b')).toBe('b');
        expect(cellToolbarTabIndex(['a', 'b'], 'b', 'a')).toBe(-1);
        expect(cellToolbarTabIndex(['a', 'b'], 'b', 'b')).toBe(0);
    });

    it('moves roving focus with wrapping and Home/End', () => {
        const keys = ['a', 'b', 'c'];
        expect(moveCellToolbarFocus(keys, 'a', 'ArrowRight')).toBe('b');
        expect(moveCellToolbarFocus(keys, 'c', 'ArrowRight')).toBe('a');
        expect(moveCellToolbarFocus(keys, 'a', 'ArrowLeft')).toBe('c');
        expect(moveCellToolbarFocus(keys, 'b', 'Home')).toBe('a');
        expect(moveCellToolbarFocus(keys, 'b', 'End')).toBe('c');
        expect(moveCellToolbarFocus(keys, 'b', 'Enter')).toBeUndefined();
        expect(moveCellToolbarFocus([], 'a', 'ArrowRight')).toBeUndefined();
    });

    it('opens, navigates and closes popup menus with focus return', () => {
        expect(openCellMenu(0)).toEqual({ state: CLOSED_CELL_MENU, focus: 'none' });
        expect(openCellMenu(3)).toEqual({ state: { open: true, activeIndex: 0 }, focus: 'item' });
        expect(openCellMenu(3, 'last')).toEqual({ state: { open: true, activeIndex: 2 }, focus: 'item' });
        expect(closeCellMenu()).toEqual({ state: CLOSED_CELL_MENU, focus: 'trigger' });
        expect(handleCellMenuKey(CLOSED_CELL_MENU, 'ArrowDown', 3)).toBeUndefined();

        const open = { open: true, activeIndex: 0 } as const;
        expect(handleCellMenuKey(open, 'ArrowDown', 3)).toEqual({
            state: { open: true, activeIndex: 1 },
            focus: 'item'
        });
        expect(handleCellMenuKey({ open: true, activeIndex: 2 }, 'ArrowDown', 3)).toEqual({
            state: { open: true, activeIndex: 0 },
            focus: 'item'
        });
        expect(handleCellMenuKey({ open: true, activeIndex: 0 }, 'ArrowUp', 3)).toEqual({
            state: { open: true, activeIndex: 2 },
            focus: 'item'
        });
        expect(handleCellMenuKey({ open: true, activeIndex: -1 }, 'ArrowUp', 3)).toEqual({
            state: { open: true, activeIndex: 2 },
            focus: 'item'
        });
        expect(handleCellMenuKey(open, 'Home', 3)).toEqual({ state: { open: true, activeIndex: 0 }, focus: 'item' });
        expect(handleCellMenuKey(open, 'End', 3)).toEqual({ state: { open: true, activeIndex: 2 }, focus: 'item' });
        expect(handleCellMenuKey(open, 'Escape', 3)).toEqual({ state: CLOSED_CELL_MENU, focus: 'trigger' });
        expect(handleCellMenuKey(open, 'a', 3)).toBeUndefined();
    });
});

describe('workbench cell operations', () => {
    it('generates unique valid cell ids avoiding collisions and preserving the 64-character limit', () => {
        const used = new Set(['alpha', 'alpha-copy', 'alpha-copy-2']);
        expect(generateUniqueCellId('alpha', used)).toBe('alpha-copy-3');
        expect(generateUniqueCellId(undefined, new Set())).toBe('cell-copy');
        const long = 'x'.repeat(80);
        const generated = generateUniqueCellId(long, new Set());
        expect(generated.length).toBeLessThanOrEqual(64);
        expect(generated).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
        expect(generated).toMatch(/-copy$/);
        expect(generateUniqueCellId('bad id/with spaces', new Set())).toBe('badidwithspaces-copy');
    });

    it('duplicates a nbformat 4.5 cell with a unique id, preserved metadata/attachments and grouped undo', () => {
        const metadata: NotebookCellMetadata = {
            id: 'alpha',
            metadata: { tags: ['one'], custom: { nested: { value: 1 } }, nukeTest: { preserve: 'source' } },
            attachments: { 'pixel.png': { 'image/png': 'base64' } },
            unknownTopLevel: { keep: true }
        };
        const cellA = new FakeCell(0, {
            cellKind: CellKind.Markup,
            language: 'markdown',
            source: '# Heading\n\nBody',
            metadata,
            outputs: [{ outputId: 'out-a', outputs: [], metadata: {} }],
            internalMetadata: { executionOrder: 3 },
            collapseState: { outputCollapsed: true }
        });
        const cellB = new FakeCell(1, { source: 'print(1)', metadata: { id: 'beta' } });
        const model = new FakeNotebookModel([cellA, cellB]);

        const result = duplicateCell(asModel(model), asCell(cellA));
        expect(result).toEqual({ applied: true });
        const edit = firstEdit(model);
        expect(edit).toMatchObject({ editType: CellEditType.Replace, index: 1, count: 0 });
        expect(edit.cells).toHaveLength(1);
        const copy = edit.cells[0] as CellData;
        expect(copy).toMatchObject({
            cellKind: CellKind.Markup,
            language: 'markdown',
            source: '# Heading\n\nBody',
            outputs: [],
            internalMetadata: {},
            collapseState: { outputCollapsed: true }
        });
        expect(copy.metadata).toMatchObject({
            id: 'alpha-copy',
            metadata: { tags: ['one'], custom: { nested: { value: 1 } }, nukeTest: { preserve: 'source' } },
            attachments: { 'pixel.png': { 'image/png': 'base64' } },
            unknownTopLevel: { keep: true }
        });
        expect(copy.metadata?.id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
        expect(copy.metadata).not.toBe(metadata);
        expect((copy.metadata as any).metadata).not.toBe((metadata as any).metadata);
        expect((copy.metadata as any).attachments).not.toBe((metadata as any).attachments);
        expect(metadata.id).toBe('alpha');
        expect((metadata as any).metadata).toEqual({ tags: ['one'], custom: { nested: { value: 1 } }, nukeTest: { preserve: 'source' } });

        expect(model.cells.map((cell) => cell.source)).toEqual(['# Heading\n\nBody', '# Heading\n\nBody', 'print(1)']);
        expect(model.cells[1].metadata.id).toBe('alpha-copy');
        expect(new Set(model.cells.map((cell) => cell.metadata.id)).size).toBe(3);

        model.undo();
        expect(model.cells).toHaveLength(2);
        expect(model.cells[0].metadata.id).toBe('alpha');
    });

    it('clears saved execution count metadata on duplicated cells', () => {
        const cell = new FakeCell(0, {
            cellKind: CellKind.Code,
            source: 'print(42)',
            metadata: { id: 'executed', execution_count: 9, metadata: { tags: ['run'] } },
            internalMetadata: { executionOrder: 9, lastRunSuccess: true, runEndTime: 123 }
        });
        const model = new FakeNotebookModel([cell]);
        expect(duplicateCell(asModel(model), asCell(cell))).toEqual({ applied: true });
        const copy = firstEdit(model).cells[0] as CellData;
        expect(copy.metadata).toEqual({ id: 'executed-copy', metadata: { tags: ['run'] } });
        expect(Object.prototype.hasOwnProperty.call(copy.metadata, 'execution_count')).toBe(false);
        expect(copy.internalMetadata).toEqual({});
        expect(model.cells[0].metadata.execution_count).toBe(9);
    });

    it('duplicates without assigning an id for legacy notebooks and preserves metadata clones', () => {
        const metadata = { metadata: { tags: ['legacy'] }, attachments: { 'a.txt': { 'text/plain': 'x' } } };
        const cell = new FakeCell(0, { source: 'x = 1', metadata });
        const model = new FakeNotebookModel([cell], { metadata: { nbformat: 4, nbformat_minor: 2 } });
        expect(duplicateCell(asModel(model), asCell(cell))).toEqual({ applied: true });
        const copy = firstEdit(model).cells[0] as CellData;
        expect(copy.metadata).toEqual(metadata);
        expect(copy.metadata).not.toBe(metadata);
        expect((copy.metadata as any).metadata).not.toBe((metadata as any).metadata);
        expect(copy.source).toBe('x = 1');
        expect(copy.language).toBe('python');
        expect(copy.cellKind).toBe(CellKind.Code);
    });

    it('assigns an id to a duplicate in nbformat 4.5 even when the source lacked one', () => {
        const cell = new FakeCell(0, { source: 'x', metadata: { metadata: { tags: [] } } });
        const model = new FakeNotebookModel([cell], { metadata: { nbformat: 4, nbformat_minor: 5 } });
        expect(duplicateCell(asModel(model), asCell(cell))).toEqual({ applied: true });
        const copy = firstEdit(model).cells[0] as CellData;
        expect(copy.metadata?.id).toBe('cell-copy');
        expect(copy.metadata?.metadata).toEqual({ tags: [] });
    });

    it('applies cell tags as one undoable metadata edit and refuses read-only models', () => {
        const cell = new FakeCell(0, {
            source: 'x = 1',
            metadata: { id: 'tagged', metadata: { tags: ['old'], custom: { keep: true } }, attachments: { 'a.txt': {} } }
        });
        const model = new FakeNotebookModel([cell]);
        expect(setCellTags(asModel(model), asCell(cell), ['parameters', 'tutorial'])).toEqual({ applied: true });
        const edit = firstEdit(model);
        expect(edit).toMatchObject({
            editType: CellEditType.Metadata,
            index: 0,
            metadata: {
                id: 'tagged',
                metadata: { tags: ['parameters', 'tutorial'], custom: { keep: true } },
                attachments: { 'a.txt': {} }
            }
        });
        const readOnly = new FakeNotebookModel([new FakeCell(1, { source: 'y = 2' })], { readOnly: true });
        expect(setCellTags(asModel(readOnly), asCell(readOnly.cells[0]), ['x'])).toEqual({
            applied: false,
            reason: WORKBENCH_CELL_READ_ONLY_REASON
        });
        expect(readOnly.recordedEdits).toHaveLength(0);
    });

    it('does not mutate read-only models or resolve missing cells for duplicate', () => {
        const cell = new FakeCell(0, { source: 'x' });
        const readOnly = new FakeNotebookModel([cell], { readOnly: true });
        expect(duplicateCell(asModel(readOnly), asCell(cell))).toEqual({
            applied: false,
            reason: WORKBENCH_CELL_READ_ONLY_REASON
        });
        expect(readOnly.recordedEdits).toHaveLength(0);

        const model = new FakeNotebookModel([new FakeCell(0, { source: 'other' })]);
        expect(duplicateCell(asModel(model), asCell(cell))).toEqual({
            applied: false,
            reason: WORKBENCH_CELL_MISSING_REASON
        });
        expect(model.recordedEdits).toHaveLength(0);
    });

    it('moves a cell up and down with boundary checks, single grouped edits and undo', () => {
        const a = new FakeCell(0, { source: 'a' });
        const b = new FakeCell(1, { source: 'b' });
        const c = new FakeCell(2, { source: 'c' });
        const model = new FakeNotebookModel([a, b, c]);

        expect(moveCell(asModel(model), asCell(b), 'down')).toEqual({ applied: true });
        expect(firstEdit(model)).toEqual({
            editType: CellEditType.Move,
            index: 1,
            length: 1,
            newIdx: 2
        });
        expect(model.cells.map((cell) => cell.source)).toEqual(['a', 'c', 'b']);
        model.undo();
        expect(model.cells.map((cell) => cell.source)).toEqual(['a', 'b', 'c']);

        model.recordedEdits = [];
        const currentB = model.cells[1];
        expect(moveCell(asModel(model), asCell(currentB), 'up')).toEqual({ applied: true });
        expect(firstEdit(model)).toEqual({
            editType: CellEditType.Move,
            index: 1,
            length: 1,
            newIdx: 0
        });
        expect(model.cells.map((cell) => cell.source)).toEqual(['b', 'a', 'c']);
        model.undo();
        expect(model.cells.map((cell) => cell.source)).toEqual(['a', 'b', 'c']);
    });

    it('returns no-op reasons at move boundaries, read-only models and missing cells', () => {
        const a = new FakeCell(0, { source: 'a' });
        const b = new FakeCell(1, { source: 'b' });
        const model = new FakeNotebookModel([a, b]);
        expect(moveCell(asModel(model), asCell(a), 'up')).toEqual({
            applied: false,
            reason: WORKBENCH_CELL_MOVE_UP_REASON
        });
        expect(moveCell(asModel(model), asCell(b), 'down')).toEqual({
            applied: false,
            reason: WORKBENCH_CELL_MOVE_DOWN_REASON
        });
        expect(model.recordedEdits).toHaveLength(0);

        const readOnly = new FakeNotebookModel([a, b], { readOnly: true });
        expect(moveCell(asModel(readOnly), asCell(a), 'down')).toEqual({
            applied: false,
            reason: WORKBENCH_CELL_READ_ONLY_REASON
        });
        expect(readOnly.recordedEdits).toHaveLength(0);

        const missing = new FakeCell(9, { source: 'missing' });
        expect(moveCell(asModel(model), asCell(missing), 'down')).toEqual({
            applied: false,
            reason: WORKBENCH_CELL_MISSING_REASON
        });
        expect(model.recordedEdits).toHaveLength(0);
    });

    it('converts safe Markdown and Code cells with stock language rules, cloned metadata and grouped undo', () => {
        const metadata: NotebookCellMetadata = {
            id: 'md-cell',
            metadata: { tags: ['doc'] }
        };
        const markdown = new FakeCell(0, {
            cellKind: CellKind.Markup,
            language: 'markdown',
            source: '# Study',
            metadata,
            internalMetadata: { executionOrder: 1 }
        });
        const code = new FakeCell(1, {
            cellKind: CellKind.Code,
            language: 'python',
            source: 'print(1)',
            metadata: { id: 'code-cell', execution_count: 5, metadata: { tags: ['run'] } },
            outputs: [],
            internalMetadata: { executionOrder: 2, lastRunSuccess: true }
        });
        const model = new FakeNotebookModel([markdown, code]);

        expect(convertCell(asModel(model), asCell(markdown), 'code')).toEqual({ applied: true });
        const toCode = firstEdit(model);
        expect(toCode).toMatchObject({ editType: CellEditType.Replace, index: 0, count: 1 });
        expect(toCode.cells[0]).toMatchObject({
            cellKind: CellKind.Code,
            language: 'python',
            source: '# Study',
            metadata: { id: 'md-cell', metadata: { tags: ['doc'] } },
            outputs: [],
            internalMetadata: {}
        });
        expect(toCode.cells[0].metadata).not.toBe(metadata);
        expect((toCode.cells[0].metadata as any).metadata).not.toBe((metadata as any).metadata);
        expect(metadata).toEqual({ id: 'md-cell', metadata: { tags: ['doc'] } });
        expect(model.cells[0]).toMatchObject({ cellKind: CellKind.Code, language: 'python', source: '# Study' });
        expect(model.cells[1].metadata.id).toBe('code-cell');
        model.undo();
        expect(model.cells[0]).toMatchObject({ cellKind: CellKind.Markup, language: 'markdown', source: '# Study' });

        model.recordedEdits = [];
        const currentCode = model.cells[1];
        expect(convertCell(asModel(model), asCell(currentCode), 'markdown')).toEqual({ applied: true });
        const toMarkdown = firstEdit(model);
        expect(toMarkdown).toMatchObject({ editType: CellEditType.Replace, index: 1, count: 1 });
        const converted = toMarkdown.cells[0] as CellData;
        expect(converted).toMatchObject({
            cellKind: CellKind.Markup,
            language: 'markdown',
            source: 'print(1)',
            metadata: { id: 'code-cell', metadata: { tags: ['run'] } },
            outputs: [],
            internalMetadata: {}
        });
        expect(Object.prototype.hasOwnProperty.call(converted.metadata, 'execution_count')).toBe(false);
        expect(model.cells[1]).toMatchObject({ cellKind: CellKind.Markup, language: 'markdown' });
        model.undo();
        expect(model.cells[1]).toMatchObject({ cellKind: CellKind.Code, language: 'python', source: 'print(1)' });
    });

    it('refuses lossy conversions that would drop Markdown attachments or code outputs', () => {
        const markdown = new FakeCell(0, {
            cellKind: CellKind.Markup,
            language: 'markdown',
            source: '![fig](attachment:fig.png)',
            metadata: { id: 'md-attach', attachments: { 'fig.png': { 'image/png': 'data' } } }
        });
        const code = new FakeCell(1, {
            cellKind: CellKind.Code,
            language: 'python',
            source: 'print(1)',
            metadata: { id: 'code-output', metadata: { tags: ['run'] } },
            outputs: [{ outputId: 'out-code', outputs: [], metadata: {} }]
        });
        const model = new FakeNotebookModel([markdown, code]);

        expect(convertCell(asModel(model), asCell(markdown), 'code')).toEqual({
            applied: false,
            reason: WORKBENCH_CELL_CONVERT_ATTACHMENTS_REASON
        });
        expect(convertCell(asModel(model), asCell(code), 'markdown')).toEqual({
            applied: false,
            reason: WORKBENCH_CELL_CONVERT_OUTPUTS_REASON
        });
        expect(model.recordedEdits).toHaveLength(0);
        expect(markdown.metadata).toEqual({ id: 'md-attach', attachments: { 'fig.png': { 'image/png': 'data' } } });
        expect(code.outputs).toHaveLength(1);
        expect(model.cells.map((cell) => cell.cellKind)).toEqual([CellKind.Markup, CellKind.Code]);
    });

    it.each([
        { nbformat: 4, metadata: { kernelspec: { language: 'python' } } },
        { language_info: { name: 'python' } },
        { kernelspec: { name: 'python3' } }
    ])('uses the declared Python language for the first code cell with metadata %j', (metadata) => {
        const markdown = new FakeCell(0, { cellKind: CellKind.Markup, language: 'markdown', source: 'print(42)' });
        const model = new FakeNotebookModel([markdown], { metadata });
        convertCell(asModel(model), asCell(markdown), 'code');
        expect(model.cells[0]).toMatchObject({ language: 'python', source: 'print(42)' });
        model.undo();
        expect(model.cells[0].language).toBe('markdown');
        insertCellRelative(asModel(model), asCell(model.cells[0]), CellKind.Code, 'below');
        expect(model.cells[1].language).toBe('python');
    });

    it('keeps an existing Plain Text cell inert without propagating its language to new Python cells', () => {
        const text = new FakeCell(0, { language: 'plaintext', source: 'notes' });
        const model = new FakeNotebookModel([text], { metadata: { kernelspec: { language: 'python' } } });
        insertCellRelative(asModel(model), asCell(text), CellKind.Code, 'below');
        expect(model.cells.map((cell) => cell.language)).toEqual(['plaintext', 'python']);
    });

    it('respects a non-Python declaration when no code cells remain', () => {
        const markdown = new FakeCell(0, { cellKind: CellKind.Markup, language: 'markdown' });
        const metadata = { nbformat: 4, metadata: { kernelspec: { language: 'julia' }, language_info: { name: 'python' } } };
        const model = new FakeNotebookModel([markdown], { metadata });
        convertCell(asModel(model), asCell(markdown), 'code');
        expect(model.cells[0].language).toBe('plaintext');
    });

    it('uses plaintext when converting a lone Markdown cell with no code-cell language', () => {
        const markdown = new FakeCell(0, {
            cellKind: CellKind.Markup,
            language: 'markdown',
            source: 'note',
            metadata: { id: 'only-md' }
        });
        const model = new FakeNotebookModel([markdown]);
        expect(convertCell(asModel(model), asCell(markdown), 'code')).toEqual({ applied: true });
        expect(firstEdit(model).cells[0]).toMatchObject({
            cellKind: CellKind.Code,
            language: 'plaintext',
            source: 'note',
            metadata: { id: 'only-md' }
        });
    });

    it('handles convert no-ops for same kind, read-only and missing cells without edits', () => {
        const markdown = new FakeCell(0, { cellKind: CellKind.Markup, language: 'markdown', source: 'md' });
        const code = new FakeCell(1, { cellKind: CellKind.Code, language: 'python', source: 'code' });
        const model = new FakeNotebookModel([markdown, code]);
        expect(convertCell(asModel(model), asCell(markdown), 'markdown')).toEqual({
            applied: false,
            reason: WORKBENCH_CELL_ALREADY_MARKDOWN_REASON
        });
        expect(convertCell(asModel(model), asCell(code), 'code')).toEqual({
            applied: false,
            reason: WORKBENCH_CELL_ALREADY_CODE_REASON
        });
        expect(model.recordedEdits).toHaveLength(0);

        const readOnly = new FakeNotebookModel([markdown, code], { readOnly: true });
        expect(convertCell(asModel(readOnly), asCell(markdown), 'code')).toEqual({
            applied: false,
            reason: WORKBENCH_CELL_READ_ONLY_REASON
        });
        expect(readOnly.recordedEdits).toHaveLength(0);

        expect(convertCell(asModel(model), asCell(new FakeCell(9, { cellKind: CellKind.Markup })), 'code')).toEqual({
            applied: false,
            reason: WORKBENCH_CELL_MISSING_REASON
        });
    });

    it('inserts anchored cells as a single grouped Replace edit with stock language selection', () => {
        const markdown = new FakeCell(0, { cellKind: CellKind.Markup, language: 'markdown', source: 'm' });
        const code = new FakeCell(1, { cellKind: CellKind.Code, language: 'python', source: 'c' });
        const model = new FakeNotebookModel([markdown, code]);

        expect(insertCellRelative(asModel(model), asCell(markdown), CellKind.Code, 'below')).toEqual({ applied: true });
        expect(firstEdit(model)).toEqual({
            editType: CellEditType.Replace,
            index: 1,
            count: 0,
            cells: [{ cellKind: CellKind.Code, language: 'python', source: '', outputs: [], metadata: {} }]
        });
        expect(model.cells.map((cell) => cell.cellKind)).toEqual([CellKind.Markup, CellKind.Code, CellKind.Code]);
        model.undo();
        expect(model.cells).toHaveLength(2);

        model.recordedEdits = [];
        const currentCode = model.cells[1];
        expect(insertCellRelative(asModel(model), asCell(currentCode), CellKind.Markup, 'above')).toEqual({ applied: true });
        expect(firstEdit(model)).toEqual({
            editType: CellEditType.Replace,
            index: 1,
            count: 0,
            cells: [{ cellKind: CellKind.Markup, language: 'markdown', source: '', outputs: [], metadata: {} }]
        });

        model.recordedEdits = [];
        expect(insertCellRelative(asModel(model), asCell(currentCode), CellKind.Code, 'above')).toEqual({ applied: true });
        expect(firstEdit(model)).toMatchObject({
            editType: CellEditType.Replace,
            index: 2,
            count: 0
        });
        expect(firstEdit(model).cells[0]).toMatchObject({ cellKind: CellKind.Code, language: 'python', source: '' });
    });

    it('does not insert for read-only models or missing anchor cells', () => {
        const cell = new FakeCell(0, { source: 'x' });
        const readOnly = new FakeNotebookModel([cell], { readOnly: true });
        expect(insertCellRelative(asModel(readOnly), asCell(cell), CellKind.Code, 'below')).toEqual({
            applied: false,
            reason: WORKBENCH_CELL_READ_ONLY_REASON
        });
        expect(readOnly.recordedEdits).toHaveLength(0);

        const model = new FakeNotebookModel([new FakeCell(0, { source: 'other' })]);
        expect(insertCellRelative(asModel(model), asCell(cell), CellKind.Code, 'above')).toEqual({
            applied: false,
            reason: WORKBENCH_CELL_MISSING_REASON
        });
        expect(model.recordedEdits).toHaveLength(0);
    });
});
