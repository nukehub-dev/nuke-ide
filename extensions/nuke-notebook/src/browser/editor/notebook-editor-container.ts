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
 * Per-editor widget container customization for the reversible Workbench
 * interface.
 *
 * Mirrors the installed Theia `NotebookEditorWidgetContainerFactory` binding.
 * For standard `jupyter-notebook` editors with the Workbench preference active,
 * only `NotebookMainToolbarRenderer` is rebound inside the per-editor child
 * container before resolving `NotebookEditorWidget` once. Every other notebook
 * type and the Classic mode resolve the stock widget untouched, so the model,
 * serializer, Save As path and widget identity remain unchanged.
 *
 * Theia version dependency: `createNotebookEditorWidgetContainer` and the
 * `NotebookMainToolbarRenderer` token are internal package exports. Recheck
 * this file when upgrading `@theia/notebook`.
 *
 * @module nuke-notebook/browser
 */

import { interfaces } from '@theia/core/shared/inversify';
import {
    createNotebookEditorWidgetContainer,
    NotebookEditorProps,
    NotebookEditorWidget
} from '@theia/notebook/lib/browser/notebook-editor-widget';
import { NotebookMainToolbarRenderer } from '@theia/notebook/lib/browser/view/notebook-main-toolbar';
import { NotebookCellToolbarFactory } from '@theia/notebook/lib/browser/view/notebook-cell-toolbar-factory';
import { NOTEBOOK_VIEW_TYPE } from '../../common/nuke-notebook-protocol';
import type { NotebookInterfaceMode } from '../notebook-workbench-preferences';
import { NotebookMarkdownCellRenderer } from '@theia/notebook/lib/browser/view/notebook-markdown-cell-view';
import { SafeClassicMarkdownCellRenderer, WorkbenchMarkdownRenderer } from '../workbench/cells/notebook-workbench-markdown-renderer';
import { WorkbenchEditorWidget } from './notebook-workbench-editor-widget';
import { NotebookCodeCellRenderer } from '@theia/notebook/lib/browser/view/notebook-code-cell-view';
import { WorkbenchNotebookMainToolbarRenderer } from '../workbench/notebook-workbench-toolbar';
import { WorkbenchNotebookCellToolbarFactory } from '../workbench/notebook-workbench-cell-toolbar-factory';
import { WorkbenchNotebookCodeCellRenderer } from '../workbench/cells/notebook-workbench-code-cell-renderer';
import { NotebookWorkbenchContext } from '../workbench/notebook-workbench-context';
import { recordNotebookInterfaceMode } from './notebook-interface-mode';

/**
 * Apply the interface choice to one per-editor child container. The stock
 * bindings are left untouched unless this is a standard notebook in workbench
 * mode.
 */
export function configureNotebookEditorContainer(
    child: interfaces.Container,
    props: Pick<NotebookEditorProps, 'notebookType'>,
    mode: NotebookInterfaceMode
): void {
    if (props.notebookType === NOTEBOOK_VIEW_TYPE && mode === 'workbench') {
        child.rebind(NotebookMainToolbarRenderer).to(WorkbenchNotebookMainToolbarRenderer).inSingletonScope();
        child.rebind(NotebookCellToolbarFactory).to(WorkbenchNotebookCellToolbarFactory).inSingletonScope();
        child.rebind(NotebookEditorWidget).to(WorkbenchEditorWidget).inSingletonScope();
        child.rebind(NotebookMarkdownCellRenderer).to(WorkbenchMarkdownRenderer).inSingletonScope();
        child.rebind(NotebookCodeCellRenderer).to(WorkbenchNotebookCodeCellRenderer).inSingletonScope();
    } else if (props.notebookType === NOTEBOOK_VIEW_TYPE) {
        // Classic keeps the stock layout but neutralizes raw HTML identically.
        child.rebind(NotebookMarkdownCellRenderer).to(SafeClassicMarkdownCellRenderer).inSingletonScope();
    }
}

/**
 * Create a notebook editor widget through the stock child-container builder,
 * rebinding only the workbench toolbar renderer when selected.
 */
export function createNukeNotebookEditorWidget(
    parent: interfaces.Container,
    props: NotebookEditorProps,
    mode: NotebookInterfaceMode
): NotebookEditorWidget {
    const child = createNotebookEditorWidgetContainer(parent, props);
    configureNotebookEditorContainer(child, props, mode);
    const isWorkbench = props.notebookType === NOTEBOOK_VIEW_TYPE && mode === 'workbench';
    if (isWorkbench) {
        child.bind(NotebookWorkbenchContext).toSelf().inSingletonScope();
    }
    const widget = child.get(NotebookEditorWidget);
    if (isWorkbench) {
        // Each Workbench editor owns its child-container context singleton; tear
        // down its model/view/cell subscriptions and per-handle emitters when
        // that editor widget itself closes. Classic mode has no context.
        const workbenchContext = child.get(NotebookWorkbenchContext);
        if (widget.isDisposed) {
            workbenchContext.dispose();
        } else {
            widget.onDidDispose(() => workbenchContext.dispose());
        }
    }
    recordNotebookInterfaceMode(widget, props.notebookType === NOTEBOOK_VIEW_TYPE ? mode : 'classic');
    return widget;
}
