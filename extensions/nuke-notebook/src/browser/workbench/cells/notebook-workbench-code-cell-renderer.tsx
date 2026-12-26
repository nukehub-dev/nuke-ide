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
 * Workbench replacement for Theia's `NotebookCodeCellRenderer`.
 *
 * Extends the stock renderer for token assignability in the per-editor child
 * container. In Workbench mode (when `NotebookWorkbenchContext` is bound) it
 * replaces the split source/sidebar/output DOM with one unified card and
 * renders outputs host-side. Without the context it falls back to the stock
 * renderer untouched. Classic mode never resolves this class.
 *
 * Theia version coupling: the base class, `CellEditor` and the cell action
 * menu constant are internal 1.78 package exports. Recheck on upgrades.
 *
 * @module nuke-notebook/browser/workbench/cells
 */

import * as React from '@theia/core/shared/react';
import { inject, injectable, optional } from '@theia/core/shared/inversify';
import { CommandRegistry } from '@theia/core/lib/common';
import { LabelParser } from '@theia/core/lib/browser/label-parser';
import { MarkdownRenderer } from '@theia/core/lib/browser/markdown-rendering/markdown-renderer';
import { EditorPreferences } from '@theia/editor/lib/common/editor-preferences';
import { MonacoEditorServices } from '@theia/monaco/lib/browser/monaco-editor';
import { NotebookCodeCellRenderer } from '@theia/notebook/lib/browser/view/notebook-code-cell-view';
import { NotebookCellActionContribution } from '@theia/notebook/lib/browser/contributions/notebook-cell-actions-contribution';
import { NotebookRendererRegistry } from '@theia/notebook/lib/browser/notebook-renderer-registry';
import { NotebookCellToolbarFactory } from '@theia/notebook/lib/browser/view/notebook-cell-toolbar-factory';
import { NotebookExecutionStateService } from '@theia/notebook/lib/browser/service/notebook-execution-state-service';
import { NotebookContextManager } from '@theia/notebook/lib/browser/service/notebook-context-manager';
import { NotebookViewportService } from '@theia/notebook/lib/browser/view/notebook-viewport-service';
import { NotebookCellEditorService } from '@theia/notebook/lib/browser/service/notebook-cell-editor-service';
import { NotebookOptionsService } from '@theia/notebook/lib/browser/service/notebook-options';
import { CellOutputWebview } from '@theia/notebook/lib/browser/renderers/cell-output-webview';
import { NotebookCellStatusBarService } from '@theia/notebook/lib/browser/service/notebook-cell-status-bar-service';
import { NotebookViewModel } from '@theia/notebook/lib/browser/view-model/notebook-view-model';
import type { NotebookCellModel } from '@theia/notebook/lib/browser/view-model/notebook-cell-model';
import type { NotebookModel } from '@theia/notebook/lib/browser/view-model/notebook-model';
import { NotebookWorkbenchContext } from '../notebook-workbench-context';
import { WorkbenchCodeCell } from './notebook-workbench-code-cell';

@injectable()
export class WorkbenchNotebookCodeCellRenderer extends NotebookCodeCellRenderer {
    // Inversify stores property injection metadata per constructor (not merged
    // along the prototype chain), so a subclass that adds its own @inject
    // property must re-declare the base renderer's injected fields.
    @inject(MonacoEditorServices)
    protected readonly monacoServices: MonacoEditorServices;

    @inject(NotebookRendererRegistry)
    protected readonly notebookRendererRegistry: NotebookRendererRegistry;

    @inject(NotebookCellToolbarFactory)
    protected readonly notebookCellToolbarFactory: NotebookCellToolbarFactory;

    @inject(NotebookExecutionStateService)
    protected readonly executionStateService: NotebookExecutionStateService;

    @inject(NotebookContextManager)
    protected readonly notebookContextManager: NotebookContextManager;

    @inject(NotebookViewportService)
    protected readonly notebookViewportService: NotebookViewportService;

    @inject(EditorPreferences)
    protected readonly editorPreferences: EditorPreferences;

    @inject(NotebookCellEditorService)
    protected readonly notebookCellEditorService: NotebookCellEditorService;

    @inject(CommandRegistry)
    protected readonly commandRegistry: CommandRegistry;

    @inject(NotebookOptionsService)
    protected readonly notebookOptionsService: NotebookOptionsService;

    @inject(MarkdownRenderer)
    protected readonly markdownRenderer: MarkdownRenderer;

    @inject(CellOutputWebview)
    protected readonly outputWebview: CellOutputWebview;

    @inject(NotebookCellStatusBarService)
    protected readonly notebookCellStatusBarService: NotebookCellStatusBarService;

    @inject(LabelParser)
    protected readonly labelParser: LabelParser;

    @inject(NotebookViewModel)
    protected readonly notebookViewModel: NotebookViewModel;

    @inject(NotebookWorkbenchContext)
    @optional()
    protected readonly workbenchContext?: NotebookWorkbenchContext;

    override render(notebookModel: NotebookModel, cell: NotebookCellModel, handle: number): React.ReactNode {
        const context = this.workbenchContext;
        if (!context) {
            return super.render(notebookModel, cell, handle);
        }
        const toolbarFactory = this.notebookCellToolbarFactory as typeof this.notebookCellToolbarFactory & {
            readonly renderCellActionsTrigger?: (
                menuPath: string[],
                cell: NotebookCellModel,
                itemOptions: { contextMenuArgs?: () => unknown[]; commandArgs?: () => unknown[] }
            ) => React.ReactNode;
        };
        const persistentActions =
            typeof toolbarFactory.renderCellActionsTrigger === 'function'
                ? toolbarFactory.renderCellActionsTrigger(NotebookCellActionContribution.ACTION_MENU, cell, {
                      contextMenuArgs: () => [cell],
                      commandArgs: () => [notebookModel, cell]
                  })
                : undefined;
        return (
            <WorkbenchCodeCell
                notebookModel={notebookModel}
                cell={cell}
                handle={handle}
                context={context}
                monacoServices={this.monacoServices}
                notebookViewModel={this.notebookViewModel}
                notebookContextManager={this.notebookContextManager}
                notebookCellEditorService={this.notebookCellEditorService}
                notebookViewportService={this.notebookViewportService}
                fontInfo={this.notebookOptionsService.editorFontInfo}
                commandRegistry={this.commandRegistry}
                executionStateService={this.executionStateService ?? context.executionStateService}
                notebookCellStatusBarService={this.notebookCellStatusBarService}
                labelParser={this.labelParser}
                persistentActions={persistentActions}
            />
        );
    }

    override renderSidebar(notebookModel: NotebookModel, cell: NotebookCellModel): React.ReactNode {
        if (!this.workbenchContext) {
            return super.renderSidebar(notebookModel, cell);
        }
        return null;
    }
}
