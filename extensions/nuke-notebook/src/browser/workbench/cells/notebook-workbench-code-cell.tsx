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
 * Workbench code cell card: one unified source and inline-output surface.
 *
 * The card reuses the stock Theia `CellEditor` so Monaco editing, keybindings,
 * completion, find, undo and focus behavior stay intact. Outputs are rendered
 * host-side from the per-editor passive output records; the shared output
 * webview is hidden in Workbench scope only.
 *
 * @module nuke-notebook/browser/workbench/cells
 */

import * as React from '@theia/core/shared/react';
import { CancellationToken, type CommandRegistry } from '@theia/core/lib/common';
import { Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type { MonacoEditorServices } from '@theia/monaco/lib/browser/monaco-editor';
import type { LabelParser } from '@theia/core/lib/browser/label-parser';
import type { NotebookContextManager } from '@theia/notebook/lib/browser/service/notebook-context-manager';
import type { NotebookCellEditorService } from '@theia/notebook/lib/browser/service/notebook-cell-editor-service';
import type {
    NotebookCellStatusBarService,
    NotebookCellStatusBarItem
} from '@theia/notebook/lib/browser/service/notebook-cell-status-bar-service';
import type { NotebookExecutionStateService } from '@theia/notebook/lib/browser/service/notebook-execution-state-service';
import type { NotebookViewportService } from '@theia/notebook/lib/browser/view/notebook-viewport-service';
import type { NotebookViewModel } from '@theia/notebook/lib/browser/view-model/notebook-view-model';
import type { NotebookCellModel } from '@theia/notebook/lib/browser/view-model/notebook-cell-model';
import type { NotebookModel } from '@theia/notebook/lib/browser/view-model/notebook-model';
import { NotebookCellExecutionState, NotebookCellsChangeType } from '@theia/notebook/lib/common';
import type { BareFontInfo } from '@theia/monaco-editor-core/esm/vs/editor/common/config/fontInfo.js';
// Theia 1.78 internal component; recheck this import when upgrading @theia/notebook.
import { CellEditor } from '@theia/notebook/lib/browser/view/notebook-cell-editor';
import type { NotebookWorkbenchContext } from '../notebook-workbench-context';
import { WORKBENCH_CELL_COMMANDS, resolveWorkbenchCellRunStatus } from '../notebook-workbench-cell-model';
import type { WorkbenchCellRunStatus } from '../notebook-workbench-cell-model';
import { WorkbenchCellOutputs } from '../outputs/notebook-workbench-output-view';
import { readCellTagsFromMetadata } from '../../../common/notebook-cell-tags';
import '../notebook-workbench-cells.css';

export interface WorkbenchCodeCellProps {
    readonly notebookModel: NotebookModel;
    readonly cell: NotebookCellModel;
    readonly handle: number;
    readonly context: NotebookWorkbenchContext;
    readonly monacoServices: MonacoEditorServices;
    readonly notebookViewModel: NotebookViewModel;
    readonly notebookContextManager: NotebookContextManager;
    readonly notebookCellEditorService: NotebookCellEditorService;
    readonly notebookViewportService?: NotebookViewportService;
    readonly fontInfo?: BareFontInfo;
    readonly commandRegistry: CommandRegistry;
    readonly executionStateService?: NotebookExecutionStateService;
    readonly notebookCellStatusBarService?: NotebookCellStatusBarService;
    readonly labelParser?: LabelParser;
    readonly persistentActions?: React.ReactNode;
}

type CommandRegistryLike = Pick<CommandRegistry, 'executeCommand'>;

export interface WorkbenchDisposableLike {
    dispose?(): void;
}

/** Prefer the handle-scoped output event, falling back to the legacy global event for lightweight hosts. */
export function subscribeWorkbenchCellOutputs(
    context: NotebookWorkbenchContext,
    cellHandle: number,
    listener: () => void
): WorkbenchDisposableLike | undefined {
    try {
        if (typeof context.onDidChangeOutputsForCell === 'function') {
            return context.onDidChangeOutputsForCell(cellHandle, listener);
        }
        if (typeof context.onDidChangeOutputs === 'function') {
            return context.onDidChangeOutputs(listener);
        }
    } catch {
        // context subscription is best effort
    }
    return undefined;
}

/** Prefer the handle-scoped selection event, falling back to the legacy global event. */
export function subscribeWorkbenchCellSelection(
    context: NotebookWorkbenchContext,
    cellHandle: number,
    listener: () => void
): WorkbenchDisposableLike | undefined {
    try {
        if (typeof context.onDidChangeSelectionForCell === 'function') {
            return context.onDidChangeSelectionForCell(cellHandle, listener);
        }
        if (typeof context.onDidChangeSelection === 'function') {
            return context.onDidChangeSelection(listener);
        }
    } catch {
        // context subscription is best effort
    }
    return undefined;
}

/** Prefer the handle-scoped view-state event, falling back to the legacy global event. */
export function subscribeWorkbenchCellViewState(
    context: NotebookWorkbenchContext,
    cellHandle: number,
    listener: () => void
): WorkbenchDisposableLike | undefined {
    try {
        if (typeof context.onDidChangeViewStateForCell === 'function') {
            return context.onDidChangeViewStateForCell(cellHandle, listener);
        }
        if (typeof context.onDidChangeViewState === 'function') {
            return context.onDidChangeViewState(listener);
        }
    } catch {
        // context subscription is best effort
    }
    return undefined;
}

/** Invoke the stock execute-cell command with explicit model and cell arguments. */
export function executeWorkbenchCell(
    commandRegistry: CommandRegistryLike,
    notebookModel: NotebookModel,
    cell: NotebookCellModel
): Promise<unknown> | undefined {
    try {
        return Promise.resolve(commandRegistry.executeCommand(WORKBENCH_CELL_COMMANDS.executeCell, notebookModel, cell));
    } catch {
        return undefined;
    }
}

/** Invoke the stock stop-cell-execution command with explicit model and cell arguments. */
export function stopWorkbenchCell(
    commandRegistry: CommandRegistryLike,
    notebookModel: NotebookModel,
    cell: NotebookCellModel
): Promise<unknown> | undefined {
    try {
        return Promise.resolve(commandRegistry.executeCommand(WORKBENCH_CELL_COMMANDS.stopCellExecution, notebookModel, cell));
    } catch {
        return undefined;
    }
}

function readExecutionState(
    service: NotebookExecutionStateService | undefined,
    cell: NotebookCellModel
): NotebookCellExecutionState | undefined {
    if (!service || typeof service.getCellExecution !== 'function') {
        return undefined;
    }
    try {
        return service.getCellExecution(cell.uri)?.state;
    } catch {
        return undefined;
    }
}

function useCellExecutionState(
    service: NotebookExecutionStateService | undefined,
    cell: NotebookCellModel
): NotebookCellExecutionState | undefined {
    const [state, setState] = React.useState<NotebookCellExecutionState | undefined>(() => readExecutionState(service, cell));
    React.useEffect(() => {
        setState(readExecutionState(service, cell));
        const disposable = subscribeExecutionState(service, cell, (event) => {
            setState(event.changed?.state);
        });
        return () => disposable?.dispose?.();
    }, [service, cell]);
    return state;
}

function readInternalMetadata(cell: NotebookCellModel): Record<string, unknown> {
    const internal = (cell as { internalMetadata?: unknown }).internalMetadata;
    return internal && typeof internal === 'object' ? (internal as Record<string, unknown>) : {};
}

function cellHasOutputs(cell: NotebookCellModel): boolean {
    try {
        return Array.isArray(cell.outputs) && cell.outputs.length > 0;
    } catch {
        return false;
    }
}

interface WorkbenchExecutionChangeEvent {
    affectsCell(uri: unknown): boolean;
    changed?: { state?: NotebookCellExecutionState };
}

interface WorkbenchExecutionListenerEntry {
    readonly cellHandle: number;
    readonly cell: NotebookCellModel;
    readonly listener: (event: WorkbenchExecutionChangeEvent) => void;
}

interface WorkbenchExecutionGroup {
    readonly entries: Set<WorkbenchExecutionListenerEntry>;
    readonly dispose: () => void;
}

const executionSubscriptionGroups = new WeakMap<object, WorkbenchExecutionGroup>();

function subscribeExecutionState(
    service: NotebookExecutionStateService | undefined,
    cell: NotebookCellModel,
    listener: (event: WorkbenchExecutionChangeEvent) => void
): WorkbenchDisposableLike | undefined {
    if (!service || typeof (service as { onDidChangeExecution?: unknown }).onDidChangeExecution !== 'function') {
        return undefined;
    }
    const key = service as unknown as object;
    let group = executionSubscriptionGroups.get(key);
    if (!group) {
        const entries = new Set<WorkbenchExecutionListenerEntry>();
        const subscribe = service.onDidChangeExecution as unknown as (
            callback: (event: WorkbenchExecutionChangeEvent) => void
        ) => WorkbenchDisposableLike | (() => void);
        const subscription = subscribe((event) => {
            const eventHandle = (event as unknown as { cellHandle?: unknown }).cellHandle;
            for (const entry of [...entries]) {
                try {
                    if (typeof eventHandle === 'number' && eventHandle !== entry.cellHandle) {
                        continue;
                    }
                    if (event.affectsCell(entry.cell.uri)) {
                        entry.listener(event);
                    }
                } catch {
                    // ignore disposed cell listeners
                }
            }
        });
        const dispose = (): void => {
            try {
                if (typeof subscription === 'function') {
                    subscription();
                } else {
                    subscription?.dispose?.();
                }
            } catch {
                // ignore disposal failures
            }
        };
        group = { entries, dispose };
        executionSubscriptionGroups.set(key, group);
    }
    const entry: WorkbenchExecutionListenerEntry = { cellHandle: cell.handle, cell, listener };
    group.entries.add(entry);
    const ownedGroup = group;
    return {
        dispose: () => {
            const current = executionSubscriptionGroups.get(key);
            if (!current || current !== ownedGroup) {
                return;
            }
            current.entries.delete(entry);
            if (current.entries.size === 0) {
                current.dispose();
                executionSubscriptionGroups.delete(key);
            }
        }
    };
}

interface StatusBarRefreshEntry {
    readonly cellHandle: number;
    readonly refresh: () => void;
}

interface StatusBarSubscriptionGroup {
    readonly entries: Set<StatusBarRefreshEntry>;
    readonly byHandle: Map<number, StatusBarRefreshEntry>;
    readonly dispose: () => void;
}

const statusBarSubscriptionGroups = new WeakMap<object, WeakMap<object, StatusBarSubscriptionGroup>>();
type StatusBarContentEvent = { readonly kind?: number; readonly index?: number };
type StatusBarModelContentSubscription = (
    listener: (events: readonly StatusBarContentEvent[]) => void
) => WorkbenchDisposableLike | (() => void);

function subscribeStatusBarRefresh(
    service: NotebookCellStatusBarService,
    notebookModel: NotebookModel,
    cell: NotebookCellModel,
    refresh: () => void
): WorkbenchDisposableLike {
    const serviceKey = service as unknown as object;
    const modelKey = notebookModel as unknown as object;
    let byModel = statusBarSubscriptionGroups.get(serviceKey);
    if (!byModel) {
        byModel = new WeakMap<object, StatusBarSubscriptionGroup>();
        statusBarSubscriptionGroups.set(serviceKey, byModel);
    }
    let group = byModel.get(modelKey);
    if (!group) {
        const entries = new Set<StatusBarRefreshEntry>();
        const byHandle = new Map<number, StatusBarRefreshEntry>();
        let serviceSubscription: unknown;
        let modelSubscription: unknown;
        const onItemsChanged = (): void => {
            for (const entry of [...entries]) {
                entry.refresh();
            }
        };
        const onModelContent = (events: readonly StatusBarContentEvent[]): void => {
            if (!Array.isArray(events)) {
                return;
            }
            let structural = false;
            for (const event of events) {
                const kind = event?.kind;
                if (kind === NotebookCellsChangeType.ModelChange || kind === NotebookCellsChangeType.Move) {
                    structural = true;
                    break;
                }
            }
            if (structural) {
                for (const entry of [...entries]) {
                    entry.refresh();
                }
                return;
            }
            for (const event of events) {
                const kind = event?.kind;
                if (
                    kind !== NotebookCellsChangeType.ChangeCellLanguage &&
                    kind !== NotebookCellsChangeType.ChangeCellMetadata &&
                    kind !== NotebookCellsChangeType.ChangeCellInternalMetadata
                ) {
                    continue;
                }
                if (typeof event.index !== 'number') {
                    continue;
                }
                const cells = notebookModel.cells as readonly NotebookCellModel[];
                const targetCell = cells[event.index];
                if (!targetCell) {
                    continue;
                }
                byHandle.get(targetCell.handle)?.refresh();
            }
        };
        try {
            if (typeof service.onDidChangeItems === 'function') {
                serviceSubscription = service.onDidChangeItems(onItemsChanged);
            }
        } catch {
            serviceSubscription = undefined;
        }
        try {
            if (typeof notebookModel.onDidChangeContent === 'function') {
                const subscribe = notebookModel.onDidChangeContent as unknown as StatusBarModelContentSubscription;
                modelSubscription = subscribe(onModelContent);
            }
        } catch {
            modelSubscription = undefined;
        }
        const disposeSubscription = (subscription: unknown): void => {
            try {
                if (typeof subscription === 'function') {
                    (subscription as () => void)();
                } else if (subscription && typeof (subscription as { dispose?: unknown }).dispose === 'function') {
                    (subscription as { dispose(): void }).dispose();
                }
            } catch {
                // ignore dispose errors
            }
        };
        const current: StatusBarSubscriptionGroup = {
            entries,
            byHandle,
            dispose: () => {
                disposeSubscription(serviceSubscription);
                disposeSubscription(modelSubscription);
            }
        };
        group = current;
        byModel.set(modelKey, group);
    }
    const entry: StatusBarRefreshEntry = { cellHandle: cell.handle, refresh };
    group.entries.add(entry);
    group.byHandle.set(cell.handle, entry);
    const ownedGroup = group;
    const groupsByModel = byModel;
    return {
        dispose: () => {
            const current = groupsByModel.get(modelKey);
            if (!current || current !== ownedGroup) {
                return;
            }
            current.entries.delete(entry);
            if (current.byHandle.get(cell.handle) === entry) {
                current.byHandle.delete(cell.handle);
            }
            if (current.entries.size === 0) {
                current.dispose();
                groupsByModel.delete(modelKey);
            }
        }
    };
}

function sameStatusBarCommand(left: NotebookCellStatusBarItem['command'], right: NotebookCellStatusBarItem['command']): boolean {
    if (left === right) {
        return true;
    }
    if (!left || !right || typeof left === 'string' || typeof right === 'string') {
        return left === right;
    }
    if (left.id !== right.id) {
        return false;
    }
    const leftArgs = left.arguments ?? [];
    const rightArgs = right.arguments ?? [];
    return leftArgs.length === rightArgs.length && leftArgs.every((arg, index) => arg === rightArgs[index]);
}

function sameStatusBarItems(left: readonly NotebookCellStatusBarItem[], right: readonly NotebookCellStatusBarItem[]): boolean {
    if (left === right) {
        return true;
    }
    if (left.length !== right.length) {
        return false;
    }
    for (let index = 0; index < left.length; index += 1) {
        const a = left[index];
        const b = right[index];
        if (
            a !== b &&
            (a.text !== b.text ||
                a.alignment !== b.alignment ||
                a.priority !== b.priority ||
                a.tooltip !== b.tooltip ||
                a.color !== b.color ||
                a.backgroundColor !== b.backgroundColor ||
                a.opacity !== b.opacity ||
                a.onlyShowWhenActive !== b.onlyShowWhenActive ||
                !sameStatusBarCommand(a.command, b.command))
        ) {
            return false;
        }
    }
    return true;
}

/** Whether a model content change can affect this cell's status bar items. */
export function statusBarContentChangeRequiresRefresh(
    events: readonly { readonly kind?: number; readonly index?: number }[] | undefined,
    cellIndex: number
): boolean {
    if (!Array.isArray(events)) {
        return false;
    }
    for (const event of events) {
        const kind = event?.kind;
        if (kind === NotebookCellsChangeType.ModelChange || kind === NotebookCellsChangeType.Move) {
            return true;
        }
        if (
            (kind === NotebookCellsChangeType.ChangeCellLanguage ||
                kind === NotebookCellsChangeType.ChangeCellMetadata ||
                kind === NotebookCellsChangeType.ChangeCellInternalMetadata) &&
            event.index === cellIndex
        ) {
            return true;
        }
    }
    return false;
}

function useStatusBarItems(
    service: NotebookCellStatusBarService | undefined,
    notebookModel: NotebookModel,
    cell: NotebookCellModel
): readonly NotebookCellStatusBarItem[] {
    const [items, setItems] = React.useState<readonly NotebookCellStatusBarItem[]>([]);
    React.useEffect(() => {
        let cancelled = false;
        if (!service || typeof service.getStatusBarItemsForCell !== 'function') {
            setItems((previous) => (previous.length === 0 ? previous : []));
            return undefined;
        }
        const refresh = async (): Promise<void> => {
            try {
                const index = notebookModel.cells.indexOf(cell);
                if (index < 0) {
                    if (!cancelled) {
                        setItems((previous) => (previous.length === 0 ? previous : []));
                    }
                    return;
                }
                const lists = await service.getStatusBarItemsForCell(
                    notebookModel.uri,
                    index,
                    notebookModel.viewType,
                    CancellationToken.None
                );
                const flattened = (Array.isArray(lists) ? lists : []).flatMap((list) =>
                    list && Array.isArray(list.items) ? list.items : []
                );
                if (!cancelled) {
                    setItems((previous) => (sameStatusBarItems(previous, flattened) ? previous : flattened));
                }
            } catch {
                if (!cancelled) {
                    setItems((previous) => (previous.length === 0 ? previous : []));
                }
            }
        };
        void refresh();
        const disposables: Array<{ dispose?(): void }> = [];
        const keep = (candidate: unknown): void => {
            if (candidate && typeof (candidate as { dispose?: unknown }).dispose === 'function') {
                disposables.push(candidate as { dispose(): void });
            }
        };
        keep(subscribeStatusBarRefresh(service, notebookModel, cell, () => void refresh()));
        return () => {
            cancelled = true;
            for (const disposable of disposables) {
                disposable.dispose?.();
            }
        };
    }, [service, notebookModel, cell]);
    return items;
}

interface StatusBarItemsProps {
    readonly items: readonly NotebookCellStatusBarItem[];
    readonly commandRegistry: CommandRegistry;
    readonly labelParser?: LabelParser;
}

export const WorkbenchCellStatusBarItems = React.memo(function WorkbenchCellStatusBarItems({
    items,
    commandRegistry,
    labelParser
}: StatusBarItemsProps) {
    if (items.length === 0) {
        return null;
    }
    const runCommand = (item: NotebookCellStatusBarItem): void => {
        if (!item.command) {
            return;
        }
        try {
            if (typeof item.command === 'string') {
                void Promise.resolve(commandRegistry.executeCommand(item.command)).catch(() => undefined);
            } else {
                void Promise.resolve(commandRegistry.executeCommand(item.command.id, ...(item.command.arguments ?? []))).catch(
                    () => undefined
                );
            }
        } catch {
            // ignore unavailable status bar commands
        }
    };
    return (
        <div className="nuke-notebook-workbench-cell-status-bar" role="toolbar" aria-label="Cell status">
            {items.map((item, index) => {
                const parts =
                    labelParser && typeof labelParser.parse === 'function'
                        ? labelParser.parse(item.text).map((part, partIndex) => {
                              if (typeof part === 'string') {
                                  return <React.Fragment key={partIndex}>{part}</React.Fragment>;
                              }
                              return (
                                  <span
                                      key={partIndex}
                                      className={`codicon codicon-${(part as { name: string }).name}`}
                                      aria-hidden="true"
                                  />
                              );
                          })
                        : item.text;
                const content = (
                    <>
                        <span className="nuke-notebook-workbench-cell-status-item-content">{parts}</span>
                    </>
                );
                if (item.command) {
                    return (
                        <button
                            key={`status-${index}`}
                            type="button"
                            className="nuke-notebook-workbench-cell-status-item nuke-notebook-workbench-cell-status-item-command"
                            aria-label={typeof item.tooltip === 'string' && item.tooltip ? item.tooltip : undefined}
                            onClick={() => runCommand(item)}
                        >
                            {content}
                        </button>
                    );
                }
                return (
                    <span key={`status-${index}`} className="nuke-notebook-workbench-cell-status-item">
                        {content}
                    </span>
                );
            })}
        </div>
    );
});

export function areWorkbenchCodeCellPropsEqual(prev: WorkbenchCodeCellProps, next: WorkbenchCodeCellProps): boolean {
    return (
        prev === next ||
        (prev.notebookModel === next.notebookModel &&
            prev.cell === next.cell &&
            prev.handle === next.handle &&
            prev.context === next.context &&
            prev.monacoServices === next.monacoServices &&
            prev.notebookViewModel === next.notebookViewModel &&
            prev.notebookContextManager === next.notebookContextManager &&
            prev.notebookCellEditorService === next.notebookCellEditorService &&
            prev.notebookViewportService === next.notebookViewportService &&
            prev.fontInfo === next.fontInfo &&
            prev.commandRegistry === next.commandRegistry &&
            prev.executionStateService === next.executionStateService &&
            prev.notebookCellStatusBarService === next.notebookCellStatusBarService &&
            prev.labelParser === next.labelParser &&
            prev.persistentActions === next.persistentActions)
    );
}

function WorkbenchCodeCellView(props: WorkbenchCodeCellProps): React.JSX.Element {
    const { notebookModel, cell, context } = props;
    const cardRef = React.useRef<HTMLDivElement>(null);
    const [, forceUpdate] = React.useReducer((value: number) => value + 1, 0);
    const executionState = useCellExecutionState(props.executionStateService, cell);
    const [interruptRequested, setInterruptRequested] = React.useState(false);
    const [liveElapsedMs, setLiveElapsedMs] = React.useState<number | undefined>(undefined);
    const [hasOutputs, setHasOutputs] = React.useState<boolean>(() => cellHasOutputs(cell));
    const hasOutputsRef = React.useRef(hasOutputs);
    hasOutputsRef.current = hasOutputs;
    const liveStartRef = React.useRef<number | undefined>(undefined);
    const statusBarItems = useStatusBarItems(props.notebookCellStatusBarService, notebookModel, cell);

    // Code defaults to horizontal scrolling inside the compact page; the
    // optional Workbench wrapping view toggle flips wordWrap without touching
    // the notebook. The editor receives the view-only options as a prop so
    // mounting a cell never mutates or restores the cell model's options.
    React.useEffect(() => {
        const disposable = subscribeWorkbenchCellViewState(context, cell.handle, () => forceUpdate());
        return () => {
            try {
                disposable?.dispose?.();
            } catch {
                // Context may already be disposing.
            }
        };
    }, [context, cell]);
    let codeWrapping = false;
    try {
        codeWrapping = context.codeWrapping === true;
    } catch {
        codeWrapping = false;
    }

    const internal = readInternalMetadata(cell);
    const runningState = executionState === NotebookCellExecutionState.Executing;

    React.useEffect(() => {
        if (executionState !== NotebookCellExecutionState.Executing) {
            setInterruptRequested(false);
        }
    }, [executionState]);

    React.useEffect(() => {
        if (!runningState) {
            liveStartRef.current = undefined;
            setLiveElapsedMs(undefined);
            return undefined;
        }
        const runStartTime = internal.runStartTime;
        const start = typeof runStartTime === 'number' && Number.isFinite(runStartTime) ? runStartTime : Date.now();
        liveStartRef.current = start;
        setLiveElapsedMs(Math.max(0, Date.now() - start));
        if (typeof setInterval !== 'function') {
            return undefined;
        }
        const timer = setInterval(() => {
            const anchored = liveStartRef.current ?? start;
            setLiveElapsedMs(Math.max(0, Date.now() - anchored));
        }, 100);
        return () => clearInterval(timer);
    }, [runningState, cell, internal.runStartTime]);

    React.useEffect(() => {
        const disposables: Array<{ dispose?(): void }> = [];
        const keep = (candidate: unknown): void => {
            if (!candidate) {
                return;
            }
            if (typeof (candidate as { dispose?: unknown }).dispose === 'function') {
                disposables.push(candidate as { dispose(): void });
            } else if (typeof candidate === 'function') {
                disposables.push({ dispose: candidate as () => void });
            }
        };
        keep(
            subscribeWorkbenchCellOutputs(context, cell.handle, () => {
                const next = cellHasOutputs(cell);
                if (hasOutputsRef.current !== next) {
                    hasOutputsRef.current = next;
                    setHasOutputs(next);
                }
            })
        );
        keep(typeof cell.onDidChangeInternalMetadata === 'function' ? cell.onDidChangeInternalMetadata(() => forceUpdate()) : undefined);
        keep(typeof cell.onDidChangeOutputVisibility === 'function' ? cell.onDidChangeOutputVisibility(() => forceUpdate()) : undefined);
        keep(
            typeof (cell as unknown as { onDidChangeMetadata?: (listener: () => void) => { dispose(): void } }).onDidChangeMetadata ===
                'function'
                ? (cell as unknown as { onDidChangeMetadata: (listener: () => void) => { dispose(): void } }).onDidChangeMetadata(() =>
                      forceUpdate()
                  )
                : undefined
        );
        return () => {
            for (const disposable of disposables) {
                disposable.dispose?.();
            }
        };
    }, [context, cell]);

    const cellTags = readCellTagsFromMetadata(cell.metadata);
    const executionOrder = internal.executionOrder;
    const status: WorkbenchCellRunStatus = resolveWorkbenchCellRunStatus({
        executionState,
        interruptRequested,
        executionOrder,
        lastRunSuccess: internal.lastRunSuccess,
        runStartTime: internal.runStartTime,
        runEndTime: internal.runEndTime,
        liveElapsedMs: runningState ? liveElapsedMs : undefined,
        readOnly: Boolean((notebookModel as { readOnly?: unknown }).readOnly),
        cellExists: notebookModel.cells.indexOf(cell) >= 0
    });

    const onRunClick = (event: React.MouseEvent<HTMLButtonElement>): void => {
        event.stopPropagation();
        if (status.running) {
            if (executionState === NotebookCellExecutionState.Executing) {
                setInterruptRequested(true);
            }
            void stopWorkbenchCell(props.commandRegistry, notebookModel, cell)?.catch(() => {
                setInterruptRequested(false);
                context.notify('Could not stop cell execution.', 'warning');
            });
            return;
        }
        if (status.runDisabled) {
            return;
        }
        void executeWorkbenchCell(props.commandRegistry, notebookModel, cell)?.catch(() => {
            context.notify('Could not run the cell.', 'warning');
        });
    };

    const onRunMouseDown = (event: React.MouseEvent<HTMLButtonElement>): void => {
        // Keep selection and Monaco focus stable when the run button is clicked with a pointer.
        event.preventDefault();
        event.stopPropagation();
    };

    const outputVisible = (cell as { outputVisible?: boolean }).outputVisible !== false;
    const showOutputs = React.useCallback((): void => {
        try {
            (cell as unknown as { outputVisible: boolean }).outputVisible = true;
        } catch {
            // ignore view-state failures
        }
        forceUpdate();
    }, [cell]);

    const metaIconClassName = status.statusIcon
        ? `codicon codicon-${status.statusIcon}${
              status.statusIcon === 'sync' ? ' theia-animation-spin nuke-notebook-workbench-code-meta-spin' : ''
          } nuke-notebook-workbench-code-meta-icon`
        : undefined;

    return (
        <div
            ref={cardRef}
            className="theia-notebook-cell-with-sidebar nuke-notebook-workbench-code-card"
            data-cell-handle={String(cell.handle)}
            data-execution-state={status.state}
            data-has-outputs={hasOutputs ? 'true' : 'false'}
            data-code-wrapping={codeWrapping ? 'on' : 'off'}
        >
            <div className="nuke-notebook-workbench-code-source">
                <div className="nuke-notebook-workbench-code-gutter">
                    <Tooltip content={status.runTooltip} position="right">
                        <button
                            type="button"
                            className={`nuke-notebook-workbench-run-button nuke-notebook-workbench-run-button-${status.state}`}
                            aria-label={status.runActionLabel}
                            aria-disabled={status.runDisabled ? 'true' : undefined}
                            data-execution-state={status.state}
                            onMouseDown={onRunMouseDown}
                            onClick={onRunClick}
                        >
                            <span
                                className={`codicon ${
                                    status.running ? 'codicon-debug-stop' : 'codicon-play'
                                } nuke-notebook-workbench-run-icon`}
                                aria-hidden="true"
                            />
                        </button>
                    </Tooltip>
                    <span
                        className="theia-notebook-code-cell-execution-order nuke-notebook-workbench-execution-count"
                        aria-label={`Execution count ${
                            typeof executionOrder === 'number' && Number.isFinite(executionOrder) ? executionOrder : 'not run'
                        }`}
                    >
                        {status.countLabel}
                    </span>
                </div>
                <div className="theia-notebook-cell-editor-container nuke-notebook-workbench-code-editor">
                    <CellEditor
                        notebookModel={notebookModel}
                        notebookViewModel={props.notebookViewModel}
                        cell={cell}
                        monacoServices={props.monacoServices}
                        notebookContextManager={props.notebookContextManager}
                        notebookViewportService={props.notebookViewportService}
                        notebookCellEditorService={props.notebookCellEditorService}
                        fontInfo={props.fontInfo}
                        workbenchCodeWrapping={codeWrapping}
                    />
                </div>
                <div className="nuke-notebook-workbench-code-rail">
                    <div
                        className={`nuke-notebook-workbench-code-meta nuke-notebook-workbench-code-meta-${status.tone}`}
                        data-state={status.state}
                    >
                        {status.statusIcon && <span className={metaIconClassName} aria-hidden="true" />}
                        {status.metaLabel && <span className="nuke-notebook-workbench-code-state-label">{status.metaLabel}</span>}
                        {status.durationLabel && <span className="nuke-notebook-workbench-code-duration">{status.durationLabel}</span>}
                    </div>
                    {props.persistentActions && <div className="nuke-notebook-workbench-code-actions-slot">{props.persistentActions}</div>}
                </div>
            </div>
            {cellTags.length > 0 && (
                <div className="nuke-notebook-workbench-code-tags" aria-label="Cell tags">
                    {cellTags.map((tag) => (
                        <span key={tag} className="nuke-notebook-workbench-code-tag">
                            {tag}
                        </span>
                    ))}
                </div>
            )}
            {statusBarItems.length > 0 && (
                <WorkbenchCellStatusBarItems
                    items={statusBarItems}
                    commandRegistry={props.commandRegistry}
                    labelParser={props.labelParser}
                />
            )}
            {hasOutputs && <WorkbenchCellOutputs context={context} cell={cell} outputVisible={outputVisible} onShowOutputs={showOutputs} />}
        </div>
    );
}

export const WorkbenchCodeCell = React.memo(WorkbenchCodeCellView, areWorkbenchCodeCellPropsEqual);
