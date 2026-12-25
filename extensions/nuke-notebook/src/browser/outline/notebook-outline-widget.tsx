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
 * Dismissible Workbench notebook outline dock.
 *
 * Tracks the active notebook editor, rebuilds headings/code rows from live
 * cell sources, preserves outline collapse state by stable model/cell/heading
 * keys, filters headings or code labels while preserving hierarchy, and jumps
 * through the editor view model without executing code. Run Section reuses
 * the existing section-resolution rules and the notebook session service's
 * explicit execution path.
 *
 * @module nuke-notebook/browser/outline
 */

import * as React from '@theia/core/shared/react';
import { inject, injectable, optional, postConstruct } from '@theia/core/shared/inversify';
import { ReactWidget } from '@theia/core/lib/browser/widgets/react-widget';
import { ApplicationShell } from '@theia/core/lib/browser';
import { MessageService } from '@theia/core/lib/common/message-service';
import { DisposableCollection } from '@theia/core/lib/common/disposable';
import { NotebookEditorWidget } from '@theia/notebook/lib/browser/notebook-editor-widget';
import { NotebookEditorWidgetService } from '@theia/notebook/lib/browser/service/notebook-editor-widget-service';
import { NotebookExecutionStateService } from '@theia/notebook/lib/browser/service/notebook-execution-state-service';
import type { NotebookModel } from '@theia/notebook/lib/browser/view-model/notebook-model';
import type { NotebookCellModel } from '@theia/notebook/lib/browser/view-model/notebook-cell-model';
import { NotebookSessionService } from '../notebook-session-service';
import { NotebookKernelController } from '../kernel/kernel-controller';
import { isNativeExecutionAvailable, subscribeNotebookReadiness } from '../kernel/notebook-readiness';
import { getModelId } from '../notebook-document-identity';
import { buildNotebookOutline, pruneCollapsedKeys, toggleCollapsedKey } from '../results/notebook-outline-model';
import type { OutlineCellLike, OutlineCellState, OutlineModel } from '../results/notebook-outline-model';
import {
    deriveCellStates,
    findCellWithState,
    outlineHeadingKeys,
    resolveRunSectionHandles,
    toOutlineCells
} from '../ux/notebook-outline-navigation';
import type { NavigationCellLike, NavigationSessionStateLike } from '../ux/notebook-outline-navigation';
import { buildOutlinePanelModel } from './notebook-outline-panel-model';
import type { OutlinePanelModel, OutlinePanelRow } from './notebook-outline-panel-model';
import { NOTEBOOK_OUTLINE_WIDGET_ID, NOTEBOOK_OUTLINE_WIDGET_LABEL } from './notebook-outline-constants';
import './notebook-outline-widget.css';

export interface OutlineSectionAction {
    readonly label: string;
    readonly handles: readonly number[];
    readonly disabledReason?: string;
}

export interface NotebookOutlinePanelProps {
    readonly panel: OutlinePanelModel;
    readonly filter: string;
    readonly onFilterChange: (value: string) => void;
    readonly onJump: (handle: number) => void;
    readonly onToggleCollapse: (key: string) => void;
    readonly onCollapseAll: () => void;
    readonly onExpandAll: () => void;
    readonly onJumpRunning?: () => void;
    readonly onJumpFailure?: () => void;
    readonly hasRunning: boolean;
    readonly hasFailure: boolean;
    readonly sectionAction?: OutlineSectionAction;
    readonly onRunSection?: (handles: readonly number[]) => void;
}

function stateClassName(row: OutlinePanelRow): string {
    return row.state === 'idle' ? '' : ` nuke-notebook-outline-state-${row.state}`;
}

function renderRow(row: OutlinePanelRow, props: NotebookOutlinePanelProps, siblings: readonly OutlinePanelRow[]): React.ReactNode {
    const rowIndex = siblings.indexOf(row);
    const next = siblings[rowIndex + 1];
    const hasNestedChildren = row.hasChildren && next !== undefined && next.depth > row.depth;
    const childRows: OutlinePanelRow[] = [];
    if (row.collapsed || !row.hasChildren) {
        // no children rendered
    } else if (next && next.depth === row.depth + 1) {
        let index = rowIndex + 1;
        while (index < siblings.length && siblings[index].depth > row.depth) {
            childRows.push(siblings[index]);
            index += 1;
        }
    }
    return (
        <li key={row.key} className="nuke-notebook-outline-row-item" data-outline-key={row.key}>
            <div
                className={`nuke-notebook-outline-row${row.isCurrent ? ' current' : ''}${stateClassName(row)}`}
                style={{ paddingLeft: `${8 + row.depth * 14}px` }}
            >
                {row.kind === 'heading' && row.hasChildren ? (
                    <button
                        type="button"
                        className="nuke-notebook-outline-disclosure"
                        aria-expanded={!row.collapsed}
                        aria-label={`${row.collapsed ? 'Expand' : 'Collapse'} section ${row.title}`}
                        onClick={() => props.onToggleCollapse(row.key)}
                    >
                        <span
                            className={`codicon ${row.collapsed ? 'codicon-chevron-right' : 'codicon-chevron-down'}`}
                            aria-hidden="true"
                        />
                    </button>
                ) : (
                    <span className="nuke-notebook-outline-disclosure-spacer" aria-hidden="true" />
                )}
                <button
                    type="button"
                    className="nuke-notebook-outline-row-button"
                    aria-current={row.isCurrent ? 'true' : undefined}
                    onClick={() => props.onJump(row.cellHandle)}
                >
                    {row.kind === 'cell' && <span className="codicon codicon-code nuke-notebook-outline-kind-icon" aria-hidden="true" />}
                    <span className="nuke-notebook-outline-row-title">{row.title}</span>
                    {row.stateLabel && (
                        <span className="nuke-notebook-outline-state-badge" aria-label={row.stateLabel}>
                            {row.stateLabel}
                        </span>
                    )}
                </button>
            </div>
            {hasNestedChildren && childRows.length > 0 && (
                <ul className="nuke-notebook-outline-list nuke-notebook-outline-child-list">
                    {childRows.map((child) => renderRow(child, props, childRows))}
                </ul>
            )}
        </li>
    );
}

/** Presentational outline panel used by the dockable widget. */
export function NotebookOutlinePanel(props: NotebookOutlinePanelProps): React.ReactElement {
    const { panel, filter } = props;
    const matchAnnouncement =
        filter.trim().length > 0
            ? `${panel.matchCount} ${panel.matchCount === 1 ? 'match' : 'matches'} for "${filter.trim()}"`
            : `${panel.headingCount} heading${panel.headingCount === 1 ? '' : 's'}, ${panel.codeCount} code cell${panel.codeCount === 1 ? '' : 's'}`;
    return (
        <div className="nuke-notebook-outline">
            <header className="nuke-notebook-outline-header">
                <h2>Notebook outline</h2>
                <div className="nuke-notebook-outline-filter-row">
                    <input
                        type="search"
                        className="nuke-notebook-outline-filter"
                        aria-label="Filter notebook outline"
                        placeholder="Filter headings or code…"
                        value={filter}
                        onChange={(event) => props.onFilterChange(event.target.value)}
                        onKeyDown={(event) => {
                            if (event.key === 'Escape' && filter.length > 0) {
                                event.preventDefault();
                                event.stopPropagation();
                                props.onFilterChange('');
                            }
                        }}
                    />
                    <span className="nuke-notebook-outline-match-count" role="status" aria-live="polite">
                        {matchAnnouncement}
                    </span>
                </div>
                <div className="nuke-notebook-outline-actions">
                    <button type="button" onClick={props.onCollapseAll} disabled={panel.headingCount === 0}>
                        Collapse all
                    </button>
                    <button type="button" onClick={props.onExpandAll} disabled={panel.headingCount === 0}>
                        Expand all
                    </button>
                    {props.hasRunning && props.onJumpRunning && (
                        <button type="button" onClick={props.onJumpRunning}>
                            Jump to running
                        </button>
                    )}
                    {props.hasFailure && props.onJumpFailure && (
                        <button type="button" onClick={props.onJumpFailure}>
                            Jump to failure
                        </button>
                    )}
                </div>
            </header>
            <nav className="nuke-notebook-outline-nav" aria-label="Notebook outline">
                {panel.emptyReason === 'no-items' && (
                    <p className="nuke-notebook-outline-empty">
                        This notebook has no headings yet. Add a Markdown cell starting with <code># Heading</code> to build a navigable
                        outline; code cells appear as entries too.
                    </p>
                )}
                {panel.emptyReason === 'no-matches' && (
                    <p className="nuke-notebook-outline-empty">
                        No outline items match “{panel.filter}”. Press Escape to clear the filter.
                    </p>
                )}
                {panel.rows.length > 0 && (
                    <ul className="nuke-notebook-outline-list">
                        {panel.rows.filter((row) => row.depth === 0).map((row) => renderRow(row, props, panel.rows))}
                    </ul>
                )}
            </nav>
            {props.sectionAction && (
                <footer className="nuke-notebook-outline-section">
                    <span className="nuke-notebook-outline-section-label">{props.sectionAction.label}</span>
                    <button
                        type="button"
                        className="nuke-notebook-outline-section-run"
                        disabled={props.sectionAction.handles.length === 0 || !props.onRunSection}
                        aria-disabled={props.sectionAction.handles.length === 0 ? 'true' : undefined}
                        onClick={() => {
                            if (props.sectionAction && props.sectionAction.handles.length > 0) {
                                props.onRunSection?.(props.sectionAction.handles);
                            }
                        }}
                    >
                        Run Section
                    </button>
                    {props.sectionAction.disabledReason && (
                        <span className="nuke-notebook-outline-section-reason" role="note">
                            {props.sectionAction.disabledReason}
                        </span>
                    )}
                </footer>
            )}
        </div>
    );
}

@injectable()
export class NotebookOutlineWidget extends ReactWidget {
    static readonly ID = NOTEBOOK_OUTLINE_WIDGET_ID;
    static readonly LABEL = NOTEBOOK_OUTLINE_WIDGET_LABEL;

    @inject(ApplicationShell)
    protected readonly shell: ApplicationShell;

    @inject(NotebookEditorWidgetService)
    protected readonly notebookEditorWidgetService: NotebookEditorWidgetService;

    @inject(NotebookSessionService)
    protected readonly sessionService: NotebookSessionService;

    @inject(NotebookExecutionStateService)
    protected readonly executionStateService: NotebookExecutionStateService;

    @inject(MessageService)
    protected readonly messageService: MessageService;

    @inject(NotebookKernelController)
    @optional()
    protected readonly kernelController?: NotebookKernelController;

    protected activeEditor?: NotebookEditorWidget;
    protected activeModel?: NotebookModel;
    protected preferredModel?: NotebookModel;
    protected lastNotebookEditor?: NotebookEditorWidget;
    protected documentKey?: string;
    protected outline?: OutlineModel;
    protected outlineCells: OutlineCellLike[] = [];
    protected navigationCells: NavigationCellLike[] = [];
    protected states = new Map<number, OutlineCellState>();
    protected selectedHandle: number | undefined;
    protected filter = '';
    protected panelModel: OutlinePanelModel = buildOutlinePanelModel({
        outline: { documentKey: '', nodes: [] }
    });
    protected sectionAction?: OutlineSectionAction;
    protected hasRunning = false;
    protected hasFailure = false;
    protected readonly collapsedByDocument = new Map<string, Set<string>>();
    protected readonly modelDisposables = new DisposableCollection();
    protected readonly sessionDisposables = new DisposableCollection();

    constructor() {
        super();
        this.scrollOptions = undefined;
        this.id = NotebookOutlineWidget.ID;
        this.title.label = NotebookOutlineWidget.LABEL;
        this.title.closable = true;
        this.title.iconClass = 'codicon codicon-list-tree';
        this.addClass('nuke-notebook-outline-widget');
    }

    @postConstruct()
    protected init(): void {
        this.toDispose.push(
            this.shell.onDidChangeCurrentWidget(() => {
                if (this.shell.currentWidget instanceof NotebookEditorWidget) {
                    this.setPreferredEditor(this.shell.currentWidget);
                }
            })
        );
        this.toDispose.push(
            this.notebookEditorWidgetService.onDidChangeFocusedEditor((editor) => {
                if (editor && editor !== this.activeEditor && this.preferredModel === undefined) {
                    this.lastNotebookEditor = editor;
                    this.refresh();
                }
            })
        );
        this.sessionDisposables.push(this.sessionService.onDidChangeSessions(() => this.refresh()));
        this.sessionDisposables.push(this.executionStateService.onDidChangeExecution(() => this.refresh()));
        this.toDispose.push(this.sessionDisposables);
        this.toDispose.push({
            dispose: subscribeNotebookReadiness(this.kernelController, () => this.refresh())
        });
        this.refresh();
    }

    /** Show the outline for a specific notebook model (called by the toggle command). */
    showNotebook(model: NotebookModel): void {
        this.preferredModel = model;
        const editors = this.notebookEditorWidgetService.getNotebookEditors?.() ?? [];
        const editor = editors.find((candidate) => candidate.model === model);
        if (editor) {
            this.setPreferredEditor(editor);
        } else {
            this.refresh();
        }
    }

    protected setPreferredEditor(editor: NotebookEditorWidget): void {
        this.preferredModel = editor.model;
        this.lastNotebookEditor = editor;
        if (editor !== this.activeEditor || editor.model !== this.activeModel) {
            this.bindEditor(editor);
        } else {
            this.refreshPanel();
        }
    }

    protected resolveActiveEditor(): NotebookEditorWidget | undefined {
        if (this.preferredModel) {
            const editors = this.notebookEditorWidgetService.getNotebookEditors?.() ?? [];
            const preferred = editors.find((candidate) => candidate.model === this.preferredModel);
            if (preferred && !preferred.isDisposed) {
                return preferred;
            }
        }
        const current = this.shell.currentWidget;
        if (current instanceof NotebookEditorWidget && current.model && !current.isDisposed) {
            return current;
        }
        const focused = this.notebookEditorWidgetService.focusedEditor;
        if (focused && focused.model && !focused.isDisposed) {
            return focused;
        }
        if (this.lastNotebookEditor && !this.lastNotebookEditor.isDisposed && this.lastNotebookEditor.model) {
            return this.lastNotebookEditor;
        }
        return undefined;
    }

    protected bindEditor(editor: NotebookEditorWidget | undefined): void {
        this.modelDisposables.dispose();
        this.activeEditor = editor;
        this.activeModel = editor?.model;
        this.documentKey = undefined;
        this.outline = undefined;
        this.outlineCells = [];
        this.navigationCells = [];
        this.selectedHandle = undefined;
        if (!editor || !editor.model) {
            this.refreshPanel();
            return;
        }
        this.lastNotebookEditor = editor;
        const model = editor.model;
        const viewModel = editor.viewModel;
        try {
            if (typeof model.onDidChangeContent === 'function') {
                this.modelDisposables.push(model.onDidChangeContent(() => this.refreshPanel()));
            }
            if (typeof model.onContentChanged === 'function') {
                this.modelDisposables.push(model.onContentChanged(() => this.refreshPanel()));
            }
            if (typeof model.onDidDispose === 'function') {
                this.modelDisposables.push(
                    model.onDidDispose(() => {
                        if (this.lastNotebookEditor === editor) {
                            this.lastNotebookEditor = undefined;
                        }
                        if (this.activeModel === model) {
                            this.activeEditor = undefined;
                            this.activeModel = undefined;
                            this.preferredModel = undefined;
                            this.refresh();
                        }
                    })
                );
            }
            if (viewModel && typeof viewModel.onDidChangeSelectedCell === 'function') {
                this.modelDisposables.push(
                    viewModel.onDidChangeSelectedCell(() => {
                        this.refreshPanel();
                    })
                );
            }
        } catch {
            // Editor may be disposing while binding.
        }
        this.refreshPanel();
    }

    protected refresh(): void {
        const editor = this.resolveActiveEditor();
        if (!editor || !editor.model) {
            if (this.activeEditor !== undefined || this.activeModel !== undefined) {
                this.bindEditor(undefined);
            } else {
                this.refreshPanel();
            }
            return;
        }
        if (editor !== this.activeEditor || editor.model !== this.activeModel) {
            this.bindEditor(editor);
            return;
        }
        this.refreshPanel();
    }

    protected refreshPanel(): void {
        const editor = this.activeEditor;
        const model = editor?.model;
        if (!editor || !model) {
            this.panelModel = buildOutlinePanelModel({ outline: { documentKey: '', nodes: [] }, filter: this.filter });
            this.sectionAction = undefined;
            this.hasRunning = false;
            this.hasFailure = false;
            this.update();
            return;
        }
        const cells = Array.isArray(model.cells) ? (model.cells as unknown as NotebookCellModel[]) : [];
        const documentKey = `${model.uri.toString()}#${getModelId(model)}`;
        const outlineCells = toOutlineCells(cells as unknown as NavigationCellLike[]);
        const outline = buildNotebookOutline(documentKey, outlineCells);
        const collapsed = pruneCollapsedKeys(this.collapsedByDocument.get(documentKey) ?? new Set<string>(), outline);
        this.collapsedByDocument.set(documentKey, collapsed);
        let sessionState: NavigationSessionStateLike | undefined;
        try {
            const state = this.sessionService.getSessionState(model.uri);
            if (state) {
                sessionState = {
                    activeCellHandles: state.activeCellHandles,
                    queuedCellHandles: state.queuedCellHandles
                };
            }
        } catch {
            sessionState = undefined;
        }
        const states = deriveCellStates(cells as unknown as NavigationCellLike[], sessionState);
        const selectedHandle =
            typeof editor.viewModel?.selectedCell?.handle === 'number' ? editor.viewModel.selectedCell.handle : undefined;
        const panelModel = buildOutlinePanelModel({
            outline,
            states,
            collapsedKeys: collapsed,
            selectedHandle,
            filter: this.filter
        });
        const runningHandle = findCellWithState(cells as unknown as NavigationCellLike[], states, ['running'], undefined, 'next');
        const failureHandle = findCellWithState(cells as unknown as NavigationCellLike[], states, ['failed'], undefined, 'next');
        let sectionAction: OutlineSectionAction | undefined;
        if (isNativeExecutionAvailable(this.kernelController)) {
            const resolution = resolveRunSectionHandles(documentKey, outlineCells, selectedHandle);
            if (resolution.source === 'section') {
                sectionAction = {
                    label: `Section: ${resolution.headingTitle ?? 'Heading'} · ${resolution.handles.length} code ${
                        resolution.handles.length === 1 ? 'cell' : 'cells'
                    }`,
                    handles: resolution.handles
                };
            } else if (resolution.source === 'cell') {
                sectionAction = {
                    label: 'Current code cell',
                    handles: resolution.handles
                };
            } else if (resolution.headingKey) {
                sectionAction = {
                    label: `Section: ${resolution.headingTitle ?? 'Heading'} · 0 code cells`,
                    handles: [],
                    disabledReason: 'This section has no code cells to run.'
                };
            }
        }
        this.documentKey = documentKey;
        this.outline = outline;
        this.outlineCells = outlineCells;
        this.navigationCells = cells as unknown as NavigationCellLike[];
        this.states = states;
        this.selectedHandle = selectedHandle;
        this.panelModel = panelModel;
        this.sectionAction = sectionAction;
        this.hasRunning = runningHandle !== undefined;
        this.hasFailure = failureHandle !== undefined;
        this.update();
    }

    protected reveal(handle: number): void {
        const editor = this.activeEditor;
        const model = editor?.model;
        if (!editor || !model) {
            void this.messageService.info('The selected outline item is no longer available.');
            return;
        }
        const cell = model.cells.find((candidate) => candidate.handle === handle);
        if (!cell) {
            void this.messageService.info('The selected outline item is no longer available.');
            return;
        }
        try {
            editor.viewModel?.setSelectedCell?.(cell, true);
            void this.shell.activateWidget(editor.id);
        } catch {
            void this.messageService.info('The notebook could not scroll to the selected outline item.');
        }
    }

    protected async runSection(handles: readonly number[]): Promise<void> {
        if (!isNativeExecutionAvailable(this.kernelController)) {
            void this.messageService.info('Native notebook execution is unavailable in this profile.');
            return;
        }
        const editor = this.activeEditor;
        const model = editor?.model;
        if (!editor || !model || handles.length === 0) {
            return;
        }
        // Recheck that every snapshotted handle still exists in the live model.
        const liveHandles = new Set(model.cells.map((cell) => cell.handle));
        const surviving = handles.filter((handle) => liveHandles.has(handle));
        if (surviving.length !== handles.length) {
            void this.messageService.warn('The notebook changed before the section could run. Review the outline and try again.');
            return;
        }
        try {
            await this.sessionService.executeCellsFromKernel(model.uri, [...surviving]);
        } catch {
            void this.messageService.error('The notebook section could not be run.');
        }
    }

    protected toggleCollapse(key: string): void {
        if (!this.documentKey) {
            return;
        }
        const current = this.collapsedByDocument.get(this.documentKey) ?? new Set<string>();
        this.collapsedByDocument.set(this.documentKey, toggleCollapsedKey(current, key));
        this.refreshPanel();
    }

    protected collapseAll(): void {
        if (!this.documentKey || !this.outline) {
            return;
        }
        this.collapsedByDocument.set(this.documentKey, new Set(outlineHeadingKeys(this.outline)));
        this.refreshPanel();
    }

    protected expandAll(): void {
        if (!this.documentKey) {
            return;
        }
        this.collapsedByDocument.set(this.documentKey, new Set());
        this.refreshPanel();
    }

    protected jumpByState(target: 'running' | 'failed'): void {
        const chosen = findCellWithState(this.navigationCells, this.states, [target], undefined, 'next');
        if (chosen === undefined) {
            void this.messageService.info(target === 'failed' ? 'No failed cell was found.' : 'No cell is currently running.');
            return;
        }
        this.reveal(chosen);
    }

    override dispose(): void {
        this.modelDisposables.dispose();
        this.sessionDisposables.dispose();
        this.activeEditor = undefined;
        this.activeModel = undefined;
        this.preferredModel = undefined;
        this.lastNotebookEditor = undefined;
        super.dispose();
    }

    protected render(): React.ReactNode {
        return (
            <NotebookOutlinePanel
                panel={this.panelModel}
                filter={this.filter}
                onFilterChange={(value) => {
                    this.filter = value;
                    this.refreshPanel();
                }}
                onJump={(handle) => this.reveal(handle)}
                onToggleCollapse={(key) => this.toggleCollapse(key)}
                onCollapseAll={() => this.collapseAll()}
                onExpandAll={() => this.expandAll()}
                onJumpRunning={() => this.jumpByState('running')}
                onJumpFailure={() => this.jumpByState('failed')}
                hasRunning={this.hasRunning}
                hasFailure={this.hasFailure}
                {...(this.sectionAction ? { sectionAction: this.sectionAction } : {})}
                onRunSection={(handles) => {
                    void this.runSection(handles);
                }}
            />
        );
    }
}
