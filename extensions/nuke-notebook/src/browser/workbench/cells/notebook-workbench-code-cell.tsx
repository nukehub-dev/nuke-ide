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
import { NotebookCellExecutionState } from '@theia/notebook/lib/common';
import type { BareFontInfo } from '@theia/monaco-editor-core/esm/vs/editor/common/config/fontInfo.js';
// Theia 1.78 internal component; recheck this import when upgrading @theia/notebook.
import { CellEditor } from '@theia/notebook/lib/browser/view/notebook-cell-editor';
import type { NotebookWorkbenchContext } from '../notebook-workbench-context';
import { WORKBENCH_CELL_COMMANDS, resolveWorkbenchCellRunStatus } from '../notebook-workbench-cell-model';
import type { WorkbenchCellRunStatus } from '../notebook-workbench-cell-model';
import { WorkbenchCellOutputs } from '../outputs/notebook-workbench-output-view';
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
        if (!service || typeof service.onDidChangeExecution !== 'function') {
            return undefined;
        }
        const disposable = service.onDidChangeExecution((event) => {
            try {
                if (event.affectsCell(cell.uri)) {
                    setState(event.changed?.state);
                }
            } catch {
                // ignore execution event lookup failures for disposed cells
            }
        });
        return () => disposable.dispose();
    }, [service, cell]);
    return state;
}

function readInternalMetadata(cell: NotebookCellModel): Record<string, unknown> {
    const internal = (cell as { internalMetadata?: unknown }).internalMetadata;
    return internal && typeof internal === 'object' ? (internal as Record<string, unknown>) : {};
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
            setItems([]);
            return undefined;
        }
        const refresh = async (): Promise<void> => {
            try {
                const index = notebookModel.cells.indexOf(cell);
                if (index < 0) {
                    if (!cancelled) {
                        setItems([]);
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
                    setItems(flattened);
                }
            } catch {
                if (!cancelled) {
                    setItems([]);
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
        keep(typeof service.onDidChangeItems === 'function' ? service.onDidChangeItems(() => void refresh()) : undefined);
        keep(typeof notebookModel.onContentChanged === 'function' ? notebookModel.onContentChanged(() => void refresh()) : undefined);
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

export const WorkbenchCellStatusBarItems: React.FC<StatusBarItemsProps> = ({ items, commandRegistry, labelParser }) => {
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
};

export const WorkbenchCodeCell: React.FC<WorkbenchCodeCellProps> = (props) => {
    const { notebookModel, cell, context } = props;
    const cardRef = React.useRef<HTMLDivElement>(null);
    const [, forceUpdate] = React.useReducer((value: number) => value + 1, 0);
    const executionState = useCellExecutionState(props.executionStateService, cell);
    const [interruptRequested, setInterruptRequested] = React.useState(false);
    const [liveElapsedMs, setLiveElapsedMs] = React.useState<number | undefined>(undefined);
    const liveStartRef = React.useRef<number | undefined>(undefined);
    const statusBarItems = useStatusBarItems(props.notebookCellStatusBarService, notebookModel, cell);

    // Code defaults to horizontal scrolling inside the compact page; the
    // optional Workbench wrapping view toggle flips wordWrap without touching
    // the notebook. View-only editor options are restored on unmount.
    React.useEffect(() => {
        if (!context.onDidChangeViewState) {
            return undefined;
        }
        const disposable = context.onDidChangeViewState(() => forceUpdate());
        return () => {
            try {
                (disposable as { dispose?: () => void } | undefined)?.dispose?.();
            } catch {
                // Context may already be disposing.
            }
        };
    }, [context]);
    let codeWrapping = false;
    try {
        codeWrapping = context.codeWrapping === true;
    } catch {
        codeWrapping = false;
    }
    React.useEffect(() => {
        const previous = cell.editorOptions;
        try {
            cell.editorOptions = {
                ...previous,
                wordWrap: codeWrapping ? 'on' : 'off',
                wrappingIndent: codeWrapping ? 'indent' : 'none',
                scrollbar: {
                    ...(previous.scrollbar ?? {}),
                    horizontal: 'auto',
                    horizontalScrollbarSize: 8
                }
            } as typeof cell.editorOptions;
        } catch {
            // Keep the stock editor options if Monaco rejects an override.
        }
        return () => {
            try {
                cell.editorOptions = previous;
            } catch {
                // Cell may be disposed while unmounting.
            }
        };
    }, [cell, codeWrapping]);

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
        try {
            keep(context.onDidChangeOutputs(() => forceUpdate()));
        } catch {
            // context subscription is best effort
        }
        keep(typeof cell.onDidChangeInternalMetadata === 'function' ? cell.onDidChangeInternalMetadata(() => forceUpdate()) : undefined);
        keep(typeof cell.onDidChangeOutputVisibility === 'function' ? cell.onDidChangeOutputVisibility(() => forceUpdate()) : undefined);
        return () => {
            for (const disposable of disposables) {
                disposable.dispose?.();
            }
        };
    }, [context, cell]);

    React.useEffect(() => {
        const node = cardRef.current;
        if (!node) {
            return undefined;
        }
        const measure = (): void => {
            try {
                (cell as unknown as { cellHeight?: number }).cellHeight = node.getBoundingClientRect().height;
            } catch {
                // ignore measurement failures while detaching
            }
        };
        measure();
        if (typeof ResizeObserver === 'undefined') {
            return undefined;
        }
        const observer = new ResizeObserver(() => measure());
        observer.observe(node);
        return () => observer.disconnect();
    }, [cell]);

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

    let records: ReturnType<NotebookWorkbenchContext['getOutputsForCell']> = [];
    try {
        records = context.getOutputsForCell(cell.handle);
    } catch {
        records = [];
    }
    const hasRawOutputs = Array.isArray(cell.outputs) && cell.outputs.length > 0;
    const outputVisible = (cell as { outputVisible?: boolean }).outputVisible !== false;
    const showOutputs = (): void => {
        try {
            (cell as unknown as { outputVisible: boolean }).outputVisible = true;
        } catch {
            // ignore view-state failures
        }
        forceUpdate();
    };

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
            data-has-outputs={records.length > 0 || hasRawOutputs ? 'true' : 'false'}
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
            <WorkbenchCellStatusBarItems items={statusBarItems} commandRegistry={props.commandRegistry} labelParser={props.labelParser} />
            <WorkbenchCellOutputs
                context={context}
                cell={cell}
                records={records}
                hasRawOutputs={hasRawOutputs}
                outputVisible={outputVisible}
                onShowOutputs={showOutputs}
            />
        </div>
    );
};
