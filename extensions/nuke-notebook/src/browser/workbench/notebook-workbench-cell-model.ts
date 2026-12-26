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
 * Pure presentation and model helpers for the Workbench notebook cell toolbar,
 * cell sidebar and safe cell operations.
 *
 * Menu descriptors retain stock labels, icons, menu paths and opaque source
 * nodes so the React adapter can route commands and submenus without dropping
 * third-party contributions. Cell operations edit the live model through one
 * single grouped `applyEdits(..., true)` call and preserve source, language,
 * cell metadata and attachments.
 *
 * @module nuke-notebook/browser/workbench
 */

import { CellEditType, CellKind } from '@theia/notebook/lib/common';
import type { CellData, CellMetadataEdit, NotebookCellMetadata } from '@theia/notebook/lib/common';
import type { NotebookCellModel } from '@theia/notebook/lib/browser/view-model/notebook-cell-model';
import type { NotebookModel } from '@theia/notebook/lib/browser/view-model/notebook-model';
import { updateCellMetadataTags } from '../../common/notebook-cell-tags';

export const WORKBENCH_CELL_INLINE_LIMIT = 4;
/** Compact contextual toolbar keeps only the workbench menus plus overflow. */
export const WORKBENCH_CELL_COMPACT_INLINE_LIMIT = 2;

export const WORKBENCH_CELL_COMMANDS = {
    executeCell: 'notebook.cell.execute-cell',
    stopCellExecution: 'notebook.cell.stop-cell-execution',
    changeLanguage: 'notebook.cell.changeLanguage',
    toggleOutputs: 'notebook.cell.toggleOutputs',
    showOutputInResults: 'nuke.notebook.showOutputInResults'
} as const;

export const WORKBENCH_CELL_READ_ONLY_REASON = 'This notebook is read-only.';
export const WORKBENCH_CELL_MISSING_REASON = 'This cell is no longer in the notebook.';
export const WORKBENCH_CELL_UNAVAILABLE_REASON = 'This action is not available for the selected cell.';
export const WORKBENCH_CELL_UNSUPPORTED_REASON = 'This cell action is not supported here.';
export const WORKBENCH_CELL_MOVE_UP_REASON = 'This cell is already first.';
export const WORKBENCH_CELL_MOVE_DOWN_REASON = 'This cell is already last.';
export const WORKBENCH_CELL_ALREADY_CODE_REASON = 'This cell is already a code cell.';
export const WORKBENCH_CELL_ALREADY_MARKDOWN_REASON = 'This cell is already a Markdown cell.';
export const WORKBENCH_CELL_CONVERT_ATTACHMENTS_REASON = 'This Markdown cell has attachments; converting to code would drop them.';
export const WORKBENCH_CELL_CONVERT_OUTPUTS_REASON = 'This code cell has outputs; converting to Markdown would drop them.';

export const WORKBENCH_CELL_LABELS = {
    toolbar: 'Cell actions',
    sidebar: 'Cell execution actions',
    insert: 'Insert',
    insertTooltip: 'Insert a cell relative to this cell',
    insertCodeAbove: 'Insert Code Above',
    insertCodeBelow: 'Insert Code Below',
    insertMarkdownAbove: 'Insert Markdown Above',
    insertMarkdownBelow: 'Insert Markdown Below',
    cell: 'Cell',
    cellTooltip: 'Cell actions',
    moveUp: 'Move Up',
    moveDown: 'Move Down',
    duplicate: 'Duplicate Cell',
    convertToCode: 'Convert to Code',
    convertToMarkdown: 'Convert to Markdown',
    editTags: 'Edit Tags',
    changeLanguage: 'Change Language',
    collapseOutput: 'Collapse Output',
    showOutput: 'Show Output',
    showInResults: 'Show in Results',
    wrapCode: 'Wrap Code',
    more: 'More',
    moreTooltip: 'More cell actions'
} as const;

export const WORKBENCH_CELL_OPERATION_IDS = {
    moveUp: 'move-up',
    moveDown: 'move-down',
    duplicate: 'duplicate',
    convertToCode: 'convert-to-code',
    convertToMarkdown: 'convert-to-markdown',
    editTags: 'edit-tags',
    changeLanguage: 'change-language',
    toggleOutputs: 'toggle-outputs',
    showInResults: 'show-in-results',
    wrapCode: 'wrap-code'
} as const;

export type WorkbenchCellOperationId = (typeof WORKBENCH_CELL_OPERATION_IDS)[keyof typeof WORKBENCH_CELL_OPERATION_IDS];

export interface WorkbenchInsertCommandIds {
    readonly codeAbove: string;
    readonly codeBelow: string;
    readonly markdownAbove: string;
    readonly markdownBelow: string;
}

export type WorkbenchInsertAvailability = Readonly<Record<keyof WorkbenchInsertCommandIds, boolean>>;

export type CellActionKind =
    'stock-command' | 'stock-submenu' | 'stock-unknown' | 'workbench-menu' | 'workbench-command' | 'workbench-operation';

export type CellMenuKey = 'insert' | 'cell' | 'overflow';

/** Presentation descriptor for one toolbar, sidebar or popup menu action. */
export interface CellMenuActionDescriptor {
    readonly key: string;
    readonly id: string;
    readonly label: string;
    readonly accessibleName: string;
    readonly tooltip: string;
    readonly description?: string;
    readonly icon?: string;
    readonly kind: CellActionKind;
    readonly enabled: boolean;
    readonly disabledReason?: string;
    readonly toggled?: boolean;
    readonly menuKey?: CellMenuKey;
    readonly menuPath?: readonly string[];
    readonly items?: readonly CellMenuActionDescriptor[];
    readonly source?: unknown;
}

export type StockCellMenuEntryKind = 'command' | 'submenu' | 'unknown';

/** Visibility-filtered stock menu node input; `source` carries the live Theia node. */
export interface StockCellMenuEntryInput {
    readonly id: string;
    readonly label?: string;
    readonly icon?: string;
    readonly kind: StockCellMenuEntryKind;
    readonly menuPath: readonly string[];
    readonly enabled: boolean;
    readonly toggled?: boolean;
    readonly readOnly?: boolean;
    readonly disabledReason?: string;
    readonly source?: unknown;
}

function normalizedLabel(label: string | undefined, fallback: string): string {
    const text = typeof label === 'string' ? label.trim() : '';
    return text.length > 0 ? text : fallback;
}

function tooltipWithReason(label: string, reason: string | undefined): string {
    return reason ? `${label}: ${reason}` : label;
}

/** Map one visible stock menu node while preserving its label, icon, path and source node. */
export function mapStockCellMenuEntry(input: StockCellMenuEntryInput): CellMenuActionDescriptor {
    const accessibleName = normalizedLabel(input.label, input.id);
    const kind: CellActionKind = input.kind === 'submenu' ? 'stock-submenu' : input.kind === 'command' ? 'stock-command' : 'stock-unknown';
    const enabled = input.kind === 'unknown' ? false : input.enabled;
    const disabledReason = enabled
        ? undefined
        : (input.disabledReason ??
          (input.kind === 'unknown'
              ? WORKBENCH_CELL_UNSUPPORTED_REASON
              : input.readOnly
                ? WORKBENCH_CELL_READ_ONLY_REASON
                : WORKBENCH_CELL_UNAVAILABLE_REASON));
    return {
        key: `${kind}:${input.id}`,
        id: input.id,
        label: accessibleName,
        accessibleName,
        tooltip: tooltipWithReason(accessibleName, disabledReason),
        ...(input.icon ? { icon: input.icon } : {}),
        kind,
        enabled,
        ...(disabledReason ? { disabledReason } : {}),
        ...(typeof input.toggled === 'boolean' ? { toggled: input.toggled } : {}),
        menuPath: input.menuPath,
        ...(input.source !== undefined ? { source: input.source } : {})
    };
}

export interface WorkbenchInsertMenuInput {
    readonly readOnly: boolean;
    readonly commandIds: WorkbenchInsertCommandIds;
    readonly availability: WorkbenchInsertAvailability;
}

/** Build the workbench-only Insert menu, hiding it when read-only or no stock command exists. */
export function buildWorkbenchInsertMenu(input: WorkbenchInsertMenuInput): CellMenuActionDescriptor | undefined {
    if (input.readOnly) {
        return undefined;
    }
    const definitions: ReadonlyArray<{
        readonly key: keyof WorkbenchInsertCommandIds;
        readonly label: string;
        readonly icon: string;
    }> = [
        { key: 'codeAbove', label: WORKBENCH_CELL_LABELS.insertCodeAbove, icon: 'codicon codicon-arrow-up' },
        { key: 'codeBelow', label: WORKBENCH_CELL_LABELS.insertCodeBelow, icon: 'codicon codicon-arrow-down' },
        { key: 'markdownAbove', label: WORKBENCH_CELL_LABELS.insertMarkdownAbove, icon: 'codicon codicon-arrow-up' },
        { key: 'markdownBelow', label: WORKBENCH_CELL_LABELS.insertMarkdownBelow, icon: 'codicon codicon-arrow-down' }
    ];
    const items: CellMenuActionDescriptor[] = [];
    for (const definition of definitions) {
        const commandId = input.commandIds[definition.key];
        if (!input.availability[definition.key] || typeof commandId !== 'string' || commandId.length === 0) {
            continue;
        }
        items.push({
            key: `insert:${definition.key}`,
            id: commandId,
            label: definition.label,
            accessibleName: definition.label,
            tooltip: definition.label,
            icon: definition.icon,
            kind: 'workbench-command',
            enabled: true
        });
    }
    if (items.length === 0) {
        return undefined;
    }
    return {
        key: 'workbench-menu:insert',
        id: 'insert',
        label: WORKBENCH_CELL_LABELS.insert,
        accessibleName: WORKBENCH_CELL_LABELS.insert,
        tooltip: WORKBENCH_CELL_LABELS.insertTooltip,
        icon: 'codicon codicon-add',
        kind: 'workbench-menu',
        enabled: true,
        menuKey: 'insert',
        items
    };
}

export interface WorkbenchCellMenuInput {
    readonly readOnly: boolean;
    readonly cellExists: boolean;
    readonly cellIndex: number;
    readonly cellCount: number;
    readonly cellKind: number;
    readonly hasAttachments?: boolean;
    readonly canToggleOutputs?: boolean;
    readonly canShowInResults?: boolean;
    readonly canChangeLanguage?: boolean;
    readonly hasOutputs?: boolean;
    readonly outputVisible?: boolean;
    /** Present when the Workbench view can toggle code wrapping. */
    readonly codeWrapping?: boolean;
}

function operationDescriptor(
    id: WorkbenchCellOperationId,
    label: string,
    icon: string,
    disabledReason: string | undefined
): CellMenuActionDescriptor {
    const enabled = disabledReason === undefined;
    return {
        key: `cell:${id}`,
        id,
        label,
        accessibleName: label,
        tooltip: tooltipWithReason(label, disabledReason),
        icon: `codicon codicon-${icon}`,
        kind: 'workbench-operation',
        enabled,
        ...(disabledReason ? { disabledReason } : {})
    };
}

/** Build the compact workbench cell menu with explicit disabled reasons for every boundary. */
export function buildWorkbenchCellMenu(input: WorkbenchCellMenuInput): CellMenuActionDescriptor {
    const commonReason = input.readOnly ? WORKBENCH_CELL_READ_ONLY_REASON : !input.cellExists ? WORKBENCH_CELL_MISSING_REASON : undefined;
    const moveUpReason = commonReason ?? (input.cellIndex <= 0 ? WORKBENCH_CELL_MOVE_UP_REASON : undefined);
    const moveDownReason = commonReason ?? (input.cellIndex >= input.cellCount - 1 ? WORKBENCH_CELL_MOVE_DOWN_REASON : undefined);
    const duplicateReason = commonReason;
    const convertToCodeReason =
        commonReason ??
        (input.cellKind === CellKind.Code
            ? WORKBENCH_CELL_ALREADY_CODE_REASON
            : input.hasAttachments
              ? WORKBENCH_CELL_CONVERT_ATTACHMENTS_REASON
              : undefined);
    const convertToMarkdownReason =
        commonReason ??
        (input.cellKind === CellKind.Markup
            ? WORKBENCH_CELL_ALREADY_MARKDOWN_REASON
            : input.hasOutputs
              ? WORKBENCH_CELL_CONVERT_OUTPUTS_REASON
              : undefined);
    const items: CellMenuActionDescriptor[] = [
        operationDescriptor(WORKBENCH_CELL_OPERATION_IDS.moveUp, WORKBENCH_CELL_LABELS.moveUp, 'arrow-up', moveUpReason),
        operationDescriptor(WORKBENCH_CELL_OPERATION_IDS.moveDown, WORKBENCH_CELL_LABELS.moveDown, 'arrow-down', moveDownReason),
        operationDescriptor(WORKBENCH_CELL_OPERATION_IDS.duplicate, WORKBENCH_CELL_LABELS.duplicate, 'copy', duplicateReason),
        operationDescriptor(WORKBENCH_CELL_OPERATION_IDS.convertToCode, WORKBENCH_CELL_LABELS.convertToCode, 'code', convertToCodeReason),
        operationDescriptor(
            WORKBENCH_CELL_OPERATION_IDS.convertToMarkdown,
            WORKBENCH_CELL_LABELS.convertToMarkdown,
            'markdown',
            convertToMarkdownReason
        ),
        operationDescriptor(WORKBENCH_CELL_OPERATION_IDS.editTags, WORKBENCH_CELL_LABELS.editTags, 'tag', commonReason)
    ];
    if (input.canChangeLanguage) {
        items.push(
            operationDescriptor(WORKBENCH_CELL_OPERATION_IDS.changeLanguage, WORKBENCH_CELL_LABELS.changeLanguage, 'globe', commonReason)
        );
    }
    if (input.canToggleOutputs && input.hasOutputs && input.cellExists) {
        const hidden = input.outputVisible === false;
        items.push(
            operationDescriptor(
                WORKBENCH_CELL_OPERATION_IDS.toggleOutputs,
                hidden ? WORKBENCH_CELL_LABELS.showOutput : WORKBENCH_CELL_LABELS.collapseOutput,
                hidden ? 'chevron-up' : 'chevron-down',
                undefined
            )
        );
    }
    if (input.canShowInResults && input.hasOutputs && input.cellExists) {
        items.push(
            operationDescriptor(WORKBENCH_CELL_OPERATION_IDS.showInResults, WORKBENCH_CELL_LABELS.showInResults, 'graph-line', undefined)
        );
    }
    if (input.codeWrapping !== undefined) {
        const wrapping = input.codeWrapping === true;
        items.push({
            key: `cell:${WORKBENCH_CELL_OPERATION_IDS.wrapCode}`,
            id: WORKBENCH_CELL_OPERATION_IDS.wrapCode,
            label: WORKBENCH_CELL_LABELS.wrapCode,
            accessibleName: WORKBENCH_CELL_LABELS.wrapCode,
            tooltip: wrapping ? 'Disable code line wrapping' : 'Wrap long code lines',
            icon: 'codicon codicon-word-wrap',
            kind: 'workbench-operation',
            enabled: true,
            toggled: wrapping
        });
    }
    return {
        key: 'workbench-menu:cell',
        id: 'cell',
        label: WORKBENCH_CELL_LABELS.cell,
        accessibleName: WORKBENCH_CELL_LABELS.cell,
        tooltip: WORKBENCH_CELL_LABELS.cellTooltip,
        icon: 'codicon codicon-list-flat',
        kind: 'workbench-menu',
        enabled: true,
        menuKey: 'cell',
        items
    };
}

export interface CellToolbarLayoutInput {
    readonly stockEntries: readonly CellMenuActionDescriptor[];
    readonly insertMenu?: CellMenuActionDescriptor;
    readonly cellMenu?: CellMenuActionDescriptor;
    readonly inlineLimit?: number;
    readonly overflowLabel?: string;
    readonly overflowTooltip?: string;
    readonly overflowIcon?: string;
}

export interface CellToolbarLayout {
    readonly inline: readonly CellMenuActionDescriptor[];
    readonly overflow: readonly CellMenuActionDescriptor[];
    readonly overflowButton?: CellMenuActionDescriptor;
}

function resolveInlineLimit(value: number | undefined): number {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 1) {
        return Math.floor(value);
    }
    return WORKBENCH_CELL_INLINE_LIMIT;
}

/**
 * Keep the workbench menus inline and spill only stock entries into the
 * compact overflow menu. Every visible stock entry remains either inline or
 * in the overflow menu in original menu order.
 */
export function buildCellToolbarLayout(input: CellToolbarLayoutInput): CellToolbarLayout {
    const limit = resolveInlineLimit(input.inlineLimit);
    const leading = input.insertMenu ? [input.insertMenu] : [];
    const trailing = input.cellMenu ? [input.cellMenu] : [];
    const menuCount = leading.length + trailing.length;
    const stockSlots = Math.max(0, limit - menuCount);
    const overflowLabel = input.overflowLabel ?? WORKBENCH_CELL_LABELS.more;
    const willOverflow = input.stockEntries.length > stockSlots;
    const inlineStock: CellMenuActionDescriptor[] = [];
    for (const entry of input.stockEntries) {
        const conflictsWithOverflow = willOverflow && entry.accessibleName.toLocaleLowerCase() === overflowLabel.toLocaleLowerCase();
        if (!conflictsWithOverflow && inlineStock.length < stockSlots) {
            inlineStock.push(entry);
        }
    }
    const overflow = input.stockEntries.filter((entry) => !inlineStock.includes(entry));
    const inline = [...leading, ...inlineStock, ...trailing];
    let overflowButton: CellMenuActionDescriptor | undefined;
    if (overflow.length > 0) {
        overflowButton = {
            key: 'workbench-menu:overflow',
            id: 'overflow',
            label: overflowLabel,
            accessibleName: overflowLabel,
            tooltip: input.overflowTooltip ?? WORKBENCH_CELL_LABELS.moreTooltip,
            icon: input.overflowIcon ?? 'codicon codicon-ellipsis',
            kind: 'workbench-menu',
            enabled: true,
            menuKey: 'overflow',
            items: overflow
        };
    }
    return { inline, overflow, ...(overflowButton ? { overflowButton } : {}) };
}

/**
 * Flatten the contextual toolbar layout into a single ordered action list for
 * the persistent code-card actions trigger. Workbench submenus are expanded in
 * place; stock items keep their original kind, disabled reasons and source.
 */
export function flattenCellToolbarActions(layout: CellToolbarLayout): CellMenuActionDescriptor[] {
    const items: CellMenuActionDescriptor[] = [];
    const append = (entry: CellMenuActionDescriptor): void => {
        if (entry.kind === 'workbench-menu') {
            for (const child of entry.items ?? []) {
                append(child);
            }
            return;
        }
        items.push(entry);
    };
    for (const entry of layout.inline) {
        append(entry);
    }
    if (layout.overflowButton) {
        append(layout.overflowButton);
    }
    for (const entry of layout.overflow) {
        // Overflow items are already included through the overflow button menu.
        if (!layout.overflowButton) {
            append(entry);
        }
    }
    return items;
}

export function resolveCellToolbarActiveKey(keys: readonly string[], activeKey: string | undefined): string | undefined {
    if (keys.length === 0) {
        return undefined;
    }
    return activeKey !== undefined && keys.includes(activeKey) ? activeKey : keys[0];
}

export function cellToolbarTabIndex(keys: readonly string[], activeKey: string | undefined, key: string): 0 | -1 {
    return resolveCellToolbarActiveKey(keys, activeKey) === key ? 0 : -1;
}

/** Roving focus for the cell toolbar; returns undefined for unhandled keys. */
export function moveCellToolbarFocus(keys: readonly string[], activeKey: string | undefined, key: string): string | undefined {
    if (keys.length === 0) {
        return undefined;
    }
    const active = resolveCellToolbarActiveKey(keys, activeKey) ?? keys[0];
    const index = keys.indexOf(active);
    if (index < 0) {
        return keys[0];
    }
    switch (key) {
        case 'ArrowRight':
            return keys[(index + 1) % keys.length];
        case 'ArrowLeft':
            return keys[(index - 1 + keys.length) % keys.length];
        case 'Home':
            return keys[0];
        case 'End':
            return keys[keys.length - 1];
        default:
            return undefined;
    }
}

export interface CellMenuState {
    readonly open: boolean;
    /** Index among menu items, -1 when closed. */
    readonly activeIndex: number;
}

export const CLOSED_CELL_MENU: CellMenuState = { open: false, activeIndex: -1 };

export type CellMenuFocus = 'none' | 'item' | 'trigger';

export interface CellMenuTransition {
    readonly state: CellMenuState;
    readonly focus: CellMenuFocus;
}

export function openCellMenu(itemCount: number, edge: 'first' | 'last' = 'first'): CellMenuTransition {
    if (itemCount <= 0) {
        return { state: CLOSED_CELL_MENU, focus: 'none' };
    }
    return {
        state: { open: true, activeIndex: edge === 'last' ? itemCount - 1 : 0 },
        focus: 'item'
    };
}

export function closeCellMenu(): CellMenuTransition {
    return { state: CLOSED_CELL_MENU, focus: 'trigger' };
}

export function handleCellMenuKey(state: CellMenuState, key: string, itemCount: number): CellMenuTransition | undefined {
    if (!state.open) {
        return undefined;
    }
    if (key === 'Escape') {
        return closeCellMenu();
    }
    if (itemCount <= 0) {
        return undefined;
    }
    const current = state.activeIndex >= 0 && state.activeIndex < itemCount ? state.activeIndex : -1;
    switch (key) {
        case 'ArrowDown':
            return {
                state: { open: true, activeIndex: current < 0 ? 0 : (current + 1) % itemCount },
                focus: 'item'
            };
        case 'ArrowUp':
            return {
                state: { open: true, activeIndex: current < 0 ? itemCount - 1 : (current - 1 + itemCount) % itemCount },
                focus: 'item'
            };
        case 'Home':
            return { state: { open: true, activeIndex: 0 }, focus: 'item' };
        case 'End':
            return { state: { open: true, activeIndex: itemCount - 1 }, focus: 'item' };
        default:
            return undefined;
    }
}

export interface CellOperationResult {
    readonly applied: boolean;
    readonly reason?: string;
}

export type WorkbenchCellRunPhase = 'idle' | 'queued' | 'executing' | 'interrupting';

export type WorkbenchCellRunState = 'idle' | 'queued' | 'executing' | 'interrupting' | 'success' | 'failed';

export type WorkbenchCellRunTone = 'idle' | 'queued' | 'executing' | 'success' | 'failed';

export interface WorkbenchCellRunStatusInput {
    /** Numeric value of Theia's `NotebookCellExecutionState`, or undefined when idle. */
    readonly executionState?: unknown;
    readonly interruptRequested?: boolean;
    readonly executionOrder?: unknown;
    readonly lastRunSuccess?: unknown;
    readonly runStartTime?: unknown;
    readonly runEndTime?: unknown;
    readonly liveElapsedMs?: unknown;
    readonly readOnly?: boolean;
    readonly cellExists?: boolean;
}

export interface WorkbenchCellRunStatus {
    readonly phase: WorkbenchCellRunPhase;
    readonly state: WorkbenchCellRunState;
    readonly running: boolean;
    readonly runDisabled: boolean;
    readonly runDisabledReason?: string;
    readonly countLabel: string;
    readonly durationLabel?: string;
    readonly metaLabel?: string;
    readonly tone: WorkbenchCellRunTone;
    readonly statusIcon?: 'check' | 'error' | 'clock' | 'sync' | 'watch';
    readonly runTooltip: string;
    readonly runActionLabel: string;
}

// Numeric mirrors of Theia's NotebookCellExecutionState (Unconfirmed=1, Pending=2, Executing=3).
const CELL_EXECUTION_UNCONFIRMED = 1;
const CELL_EXECUTION_PENDING = 2;
const CELL_EXECUTION_EXECUTING = 3;

/** Format the saved execution count, preserving a valid zero and never rendering a stray zero. */
export function formatExecutionCount(value: unknown): string {
    return typeof value === 'number' && Number.isFinite(value) ? `[${value}]` : '[ ]';
}

/** Format a real duration in seconds with one decimal place; undefined for missing/invalid values. */
export function formatCellDuration(ms: unknown): string | undefined {
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) {
        return undefined;
    }
    return `${(ms / 1000).toFixed(1)} s`;
}

/** Derive the run gutter button, count and upper-right metadata from real cell state. */
export function resolveWorkbenchCellRunStatus(input: WorkbenchCellRunStatusInput): WorkbenchCellRunStatus {
    const stateValue = typeof input.executionState === 'number' ? input.executionState : undefined;
    const queued = stateValue === CELL_EXECUTION_UNCONFIRMED || stateValue === CELL_EXECUTION_PENDING;
    const executing = stateValue === CELL_EXECUTION_EXECUTING;
    const phase: WorkbenchCellRunPhase = executing ? (input.interruptRequested ? 'interrupting' : 'executing') : queued ? 'queued' : 'idle';
    const running = phase !== 'idle';
    const disabledReason = input.readOnly
        ? WORKBENCH_CELL_READ_ONLY_REASON
        : input.cellExists === false
          ? WORKBENCH_CELL_MISSING_REASON
          : undefined;
    const countLabel = formatExecutionCount(input.executionOrder);
    let durationLabel: string | undefined;
    let metaLabel: string | undefined;
    let tone: WorkbenchCellRunTone = 'idle';
    let statusIcon: WorkbenchCellRunStatus['statusIcon'];
    let state: WorkbenchCellRunState = 'idle';

    if (running) {
        state = phase;
        tone = phase === 'queued' ? 'queued' : 'executing';
        statusIcon = phase === 'queued' ? 'clock' : 'sync';
        metaLabel = phase === 'queued' ? 'Queued' : phase === 'interrupting' ? 'Interrupting…' : undefined;
        if (phase !== 'queued') {
            if (typeof input.liveElapsedMs === 'number' && Number.isFinite(input.liveElapsedMs) && input.liveElapsedMs >= 0) {
                durationLabel = formatCellDuration(input.liveElapsedMs);
            } else if (
                typeof input.runStartTime === 'number' &&
                Number.isFinite(input.runStartTime) &&
                typeof input.runEndTime === 'number' &&
                Number.isFinite(input.runEndTime) &&
                input.runEndTime >= input.runStartTime
            ) {
                durationLabel = formatCellDuration(input.runEndTime - input.runStartTime);
            }
        }
    } else {
        const hasStart = typeof input.runStartTime === 'number' && Number.isFinite(input.runStartTime);
        const hasEnd = typeof input.runEndTime === 'number' && Number.isFinite(input.runEndTime);
        if (hasStart && hasEnd && (input.runEndTime as number) >= (input.runStartTime as number)) {
            durationLabel = formatCellDuration((input.runEndTime as number) - (input.runStartTime as number));
        }
        if (input.lastRunSuccess === false) {
            state = 'failed';
            tone = 'failed';
            statusIcon = 'error';
        } else if (input.lastRunSuccess === true) {
            state = 'success';
            tone = 'success';
            statusIcon = 'check';
        } else if (durationLabel !== undefined) {
            statusIcon = 'watch';
        }
    }

    const runDisabledReason = running ? undefined : disabledReason;
    const runActionLabel = running ? 'Stop cell execution' : 'Run cell';
    const runTooltip = running ? 'Stop cell execution' : disabledReason ? `Run cell: ${disabledReason}` : 'Run cell';
    return {
        phase,
        state,
        running,
        runDisabled: !running && disabledReason !== undefined,
        ...(runDisabledReason ? { runDisabledReason } : {}),
        countLabel,
        ...(durationLabel !== undefined ? { durationLabel } : {}),
        ...(metaLabel ? { metaLabel } : {}),
        tone,
        ...(statusIcon ? { statusIcon } : {}),
        runTooltip,
        runActionLabel
    };
}

export type CellMoveDirection = 'up' | 'down';
export type CellInsertDirection = 'above' | 'below';
export type CellConvertTarget = 'code' | 'markdown';

const CELL_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

function appliedResult(): CellOperationResult {
    return { applied: true };
}

function noOpResult(reason: string): CellOperationResult {
    return { applied: false, reason };
}

function isReadOnlyModel(model: NotebookModel | undefined): boolean {
    return Boolean(model && (model as { readOnly?: unknown }).readOnly);
}

function cloneJsonValue(value: unknown): unknown {
    if (Array.isArray(value)) {
        return value.map(cloneJsonValue);
    }
    if (value && typeof value === 'object') {
        const clone: Record<string, unknown> = {};
        for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
            clone[key] = cloneJsonValue(entry);
        }
        return clone;
    }
    return value;
}

function cloneCellMetadata(metadata: NotebookCellMetadata | undefined): NotebookCellMetadata {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
        return {};
    }
    return cloneJsonValue(metadata) as NotebookCellMetadata;
}

function cellHasAttachments(metadata: NotebookCellMetadata | undefined): boolean {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
        return false;
    }
    const attachments = (metadata as { attachments?: unknown }).attachments;
    if (!attachments || typeof attachments !== 'object' || Array.isArray(attachments)) {
        return false;
    }
    return Object.keys(attachments as Record<string, unknown>).length > 0;
}

function cellHasOutputs(data: CellData): boolean {
    return Array.isArray(data.outputs) && data.outputs.length > 0;
}

function stripExecutionCount(metadata: NotebookCellMetadata): NotebookCellMetadata {
    const record = metadata as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(record, 'execution_count')) {
        delete record.execution_count;
    }
    return metadata;
}

function readCellData(cell: NotebookCellModel): CellData {
    if (typeof cell.getData === 'function') {
        return cell.getData();
    }
    return {
        cellKind: cell.cellKind,
        language: cell.language ?? (cell.cellKind === CellKind.Markup ? 'markdown' : 'plaintext'),
        source: typeof cell.source === 'string' ? cell.source : cell.text,
        outputs: (Array.isArray(cell.outputs) ? cell.outputs : []) as unknown as CellData['outputs'],
        metadata: cell.metadata,
        internalMetadata: cell.internalMetadata
    };
}

function readCellDocumentId(cell: NotebookCellModel): string | undefined {
    const metadata = cell.metadata as Record<string, unknown> | undefined;
    if (metadata && typeof metadata === 'object') {
        const metadataId = metadata.id;
        if (typeof metadataId === 'string' && metadataId.length > 0) {
            return metadataId;
        }
    }
    const directId = (cell as unknown as { id?: unknown }).id;
    return typeof directId === 'string' && directId.length > 0 ? directId : undefined;
}

function collectUsedCellIds(model: NotebookModel): Set<string> {
    const used = new Set<string>();
    for (const cell of model.cells) {
        const id = readCellDocumentId(cell);
        if (id !== undefined) {
            used.add(id);
        }
    }
    return used;
}

function notebookRequiresCellIds(model: NotebookModel): boolean {
    const metadata = model.metadata as Record<string, unknown> | undefined;
    if (!metadata || typeof metadata !== 'object') {
        return false;
    }
    const nbformat = typeof metadata.nbformat === 'number' ? metadata.nbformat : undefined;
    const nbformatMinor = typeof metadata.nbformat_minor === 'number' ? metadata.nbformat_minor : undefined;
    if (nbformat === undefined) {
        return false;
    }
    if (nbformat > 4) {
        return true;
    }
    return nbformat === 4 && (nbformatMinor ?? 0) >= 5;
}

/** Generate a valid, unused nbformat 4.5 cell id token without mutating `used`. */
export function generateUniqueCellId(sourceId: string | undefined, used: ReadonlySet<string>): string {
    const sanitized = typeof sourceId === 'string' ? sourceId.replace(/[^A-Za-z0-9_-]/g, '') : '';
    const base = (sanitized.length > 0 ? sanitized : 'cell').slice(0, 47);
    const stem = `${base}-copy`;
    let candidate = stem;
    let suffix = 2;
    while (used.has(candidate) || !CELL_ID_PATTERN.test(candidate)) {
        const suffixText = `-${suffix}`;
        candidate = `${stem.slice(0, 64 - suffixText.length)}${suffixText}`;
        suffix += 1;
    }
    return candidate;
}

/** Resolve the notebook's preferred code-cell language using the stock rule. */
export function resolveNotebookCodeLanguage(model: NotebookModel): string {
    const language = model.cells.find((cell) => cell.cellKind === CellKind.Code)?.language;
    return language ?? 'plaintext';
}

/**
 * Duplicate a cell directly below itself as one grouped Replace edit. Source,
 * language, kind, metadata, attachments and collapse state are preserved; the
 * duplicate gets a fresh unique id when ids are present or required, and
 * outputs/internal execution metadata are reset to avoid shared output ids.
 */
export function duplicateCell(model: NotebookModel, cell: NotebookCellModel): CellOperationResult {
    if (isReadOnlyModel(model)) {
        return noOpResult(WORKBENCH_CELL_READ_ONLY_REASON);
    }
    const index = model.cells.indexOf(cell);
    if (index < 0) {
        return noOpResult(WORKBENCH_CELL_MISSING_REASON);
    }
    const data = readCellData(cell);
    const metadata = stripExecutionCount(cloneCellMetadata(data.metadata));
    const sourceId = readCellDocumentId(cell);
    const requiresId = notebookRequiresCellIds(model);
    if (sourceId !== undefined || requiresId) {
        const used = collectUsedCellIds(model);
        metadata.id = generateUniqueCellId(sourceId, used);
    }
    const copy: CellData = {
        cellKind: data.cellKind,
        language: data.language,
        source: data.source,
        outputs: [],
        metadata,
        internalMetadata: {},
        ...(data.collapseState !== undefined ? { collapseState: data.collapseState } : {})
    };
    model.applyEdits([{ editType: CellEditType.Replace, index: index + 1, count: 0, cells: [copy] }], true);
    return appliedResult();
}

/** Move one cell up or down with boundary checks and a single grouped Move edit. */
export function moveCell(model: NotebookModel, cell: NotebookCellModel, direction: CellMoveDirection): CellOperationResult {
    if (isReadOnlyModel(model)) {
        return noOpResult(WORKBENCH_CELL_READ_ONLY_REASON);
    }
    const index = model.cells.indexOf(cell);
    if (index < 0) {
        return noOpResult(WORKBENCH_CELL_MISSING_REASON);
    }
    if (direction === 'up') {
        if (index <= 0) {
            return noOpResult(WORKBENCH_CELL_MOVE_UP_REASON);
        }
        model.applyEdits([{ editType: CellEditType.Move, index, length: 1, newIdx: index - 1 }], true);
        return appliedResult();
    }
    if (index >= model.cells.length - 1) {
        return noOpResult(WORKBENCH_CELL_MOVE_DOWN_REASON);
    }
    model.applyEdits([{ editType: CellEditType.Move, index, length: 1, newIdx: index + 1 }], true);
    return appliedResult();
}

/**
 * Convert a cell between Markdown and Code with one grouped Replace edit.
 * Source and metadata are cloned; conversion fails closed when it would drop
 * data the target cell type cannot represent: Markdown attachments or code
 * outputs. Converting a code cell without outputs clears its execution state
 * so a later conversion cannot resurrect a stale execution count.
 */
/** Apply validated tags (without display truncation) through one undoable metadata edit. */
export function setCellTags(model: NotebookModel, cell: NotebookCellModel, tags: readonly string[]): CellOperationResult {
    if (isReadOnlyModel(model)) {
        return noOpResult(WORKBENCH_CELL_READ_ONLY_REASON);
    }
    const index = model.cells.indexOf(cell);
    if (index < 0) {
        return noOpResult(WORKBENCH_CELL_MISSING_REASON);
    }
    try {
        const metadata = updateCellMetadataTags(cell.metadata, tags) as NotebookCellMetadata;
        const edit: CellMetadataEdit = {
            editType: CellEditType.Metadata,
            index,
            metadata
        };
        model.applyEdits([edit], true);
        return { applied: true };
    } catch {
        return noOpResult(WORKBENCH_CELL_UNSUPPORTED_REASON);
    }
}

export function convertCell(model: NotebookModel, cell: NotebookCellModel, target: CellConvertTarget): CellOperationResult {
    if (isReadOnlyModel(model)) {
        return noOpResult(WORKBENCH_CELL_READ_ONLY_REASON);
    }
    const index = model.cells.indexOf(cell);
    if (index < 0) {
        return noOpResult(WORKBENCH_CELL_MISSING_REASON);
    }
    const targetKind = target === 'code' ? CellKind.Code : CellKind.Markup;
    if (cell.cellKind === targetKind) {
        return noOpResult(target === 'code' ? WORKBENCH_CELL_ALREADY_CODE_REASON : WORKBENCH_CELL_ALREADY_MARKDOWN_REASON);
    }
    const data = readCellData(cell);
    if (target === 'code') {
        if (cellHasAttachments(data.metadata)) {
            return noOpResult(WORKBENCH_CELL_CONVERT_ATTACHMENTS_REASON);
        }
    } else if (cellHasOutputs(data)) {
        return noOpResult(WORKBENCH_CELL_CONVERT_OUTPUTS_REASON);
    }
    const language = target === 'markdown' ? 'markdown' : resolveNotebookCodeLanguage(model);
    const metadata = cloneCellMetadata(data.metadata);
    if (target === 'markdown') {
        stripExecutionCount(metadata);
    }
    const converted: CellData = {
        ...data,
        cellKind: targetKind,
        language,
        metadata,
        outputs: [],
        internalMetadata: {}
    };
    model.applyEdits([{ editType: CellEditType.Replace, index, count: 1, cells: [converted] }], true);
    return appliedResult();
}

/**
 * Anchor-relative insertion fallback used only when the focused editor cannot
 * safely resolve the stock insertion command's target. Mirrors the stock
 * Replace edit, language selection and empty cell shape.
 */
export function insertCellRelative(
    model: NotebookModel,
    cell: NotebookCellModel,
    cellKind: CellKind,
    direction: CellInsertDirection
): CellOperationResult {
    if (isReadOnlyModel(model)) {
        return noOpResult(WORKBENCH_CELL_READ_ONLY_REASON);
    }
    const index = model.cells.indexOf(cell);
    if (index < 0) {
        return noOpResult(WORKBENCH_CELL_MISSING_REASON);
    }
    const insertIndex = index + (direction === 'below' ? 1 : 0);
    const language = cellKind === CellKind.Code ? resolveNotebookCodeLanguage(model) : 'markdown';
    model.applyEdits(
        [
            {
                editType: CellEditType.Replace,
                index: insertIndex,
                count: 0,
                cells: [{ cellKind, language, source: '', outputs: [], metadata: {} }]
            }
        ],
        true
    );
    return appliedResult();
}
