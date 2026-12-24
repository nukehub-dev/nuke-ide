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
// POSSIBILITY OF SUCH DAMAGE. SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(__dirname, '../../../../../..');
const NOTEBOOK_VIEW = path.join(REPO_ROOT, 'node_modules', '@theia', 'notebook');

function readPair(viewFile: string): { readonly source: string; readonly lib: string } {
    return {
        source: fs.readFileSync(path.join(NOTEBOOK_VIEW, 'src', 'browser', 'view', viewFile), 'utf-8'),
        lib: fs.readFileSync(path.join(NOTEBOOK_VIEW, 'lib', 'browser', 'view', viewFile.replace(/\.tsx$/, '.js')), 'utf-8')
    };
}

function readWorkbench(relativePath: string): string {
    return fs.readFileSync(path.join(REPO_ROOT, 'extensions', 'nuke-notebook', 'src', 'browser', 'workbench', relativePath), 'utf-8');
}

describe('shipped Theia notebook view performance contract', () => {
    it('keeps cell height observation idempotent and cleaned up in both src and lib', () => {
        const { source, lib } = readPair('notebook-cell-list-view.tsx');
        for (const text of [source, lib]) {
            expect(text).toContain('cellHeightObservations');
            expect(text).toContain('cellHeightElements');
            expect(text).toContain('scheduleCellHeightCleanup');
            expect(text).toContain('pendingCleanup');
            expect(text).toContain("typeof ResizeObserver !== 'undefined'");
            expect(text).toContain('.disconnect()');
            expect(text).not.toContain('new ResizeObserver(entries');
        }
    });

    it('memoizes list rows while isolating cell content, sidebar and toolbar renderers', () => {
        const { source, lib } = readPair('notebook-cell-list-view.tsx');
        for (const text of [source, lib]) {
            expect(text).toContain('areNotebookCellRowPropsEqual');
            expect(text).toContain('NotebookCellRow');
            expect(text).toContain('NotebookCellContent');
            expect(text).toContain('NotebookCellSidebarContent');
            expect(text).toContain('NotebookCellToolbarContent');
            expect(text).toContain('NotebookCellDividerSlot');
            expect(text).toContain('React.memo');
        }
    });

    it('keeps CellEditor refs, resize observation and selection blur subscriptions stable', () => {
        const { source, lib } = readPair('notebook-cell-editor.tsx');
        for (const text of [source, lib]) {
            expect(text).toContain('containerRef');
            expect(text).toContain('this.container === next');
            expect(text).toContain('subscribeSelectionBlur');
            expect(text).toContain('shouldComponentUpdate');
            expect(text).not.toContain('ref: container => this.setContainer(container)');
            expect(text).not.toContain('ref={container => this.setContainer(container)}');
        }
    });

    it('uses stable markdown ref callbacks and commits content in a layout effect', () => {
        const { source, lib } = readPair('notebook-markdown-cell-view.tsx');
        for (const text of [source, lib]) {
            expect(text).toContain('editorRef');
            expect(text).toContain('contentElementRef');
            expect(text).toContain('useLayoutEffect');
            expect(text).toContain('replaceChildren');
            expect(text).not.toContain('ref: ref => observeCellHeight');
            expect(text).not.toContain('ref={ref => observeCellHeight');
            expect(text).not.toContain('ref={node =>');
        }
    });

    it('defers cell height measurement to ResizeObserver sizes and reuses cell list elements', () => {
        const { source, lib } = readPair('notebook-cell-list-view.tsx');
        for (const text of [source, lib]) {
            expect(text).toContain('measureCellHeightFromEntry');
            expect(text).toContain('borderBoxSize');
            expect(text).toContain('scheduleCellHeightMeasure');
            expect(text).toContain('theia-notebook-cell-code');
            expect(text).toContain('theia-notebook-cell-markdown');
            expect(text).toContain('dividerElementCache');
            expect(text).toContain('rowElementCache');
            expect(text).toContain('cachedElement');
            expect(text).not.toContain('new ResizeObserver(entries');
        }
    });

    it('observes editor visibility with IntersectionObserver and marks Workbench section headings', () => {
        const editor = readPair('notebook-cell-editor.tsx');
        for (const text of [editor.source, editor.lib]) {
            expect(text).toContain('IntersectionObserver');
            expect(text).toContain('observeEditorVisibility');
            expect(text).toContain('clearVisibilityObservation');
            expect(text).toContain('visibilityObserver');
            expect(text).toContain('workbenchCodeWrapping');
            expect(text).toContain('collectEditorOptions');
            expect(text).toContain('componentDidUpdate');
            expect(text).toContain('scheduleDeferredEditorInit');
            expect(text).toContain('deferredEditorInitializers');
            expect(text).toContain('markEditorCell');
            expect(text).toContain('theia-notebook-cell-has-editor');
        }
        const markdown = readPair('notebook-markdown-cell-view.tsx');
        for (const text of [markdown.source, markdown.lib]) {
            expect(text).toContain('nuke-notebook-workbench-section-start');
            expect(text).toContain('startsWithSectionHeading');
        }
    });

    it('skips only the initial top-row scroll pass and keeps cell kind classes', () => {
        const { source, lib } = readPair('notebook-cell-list-view.tsx');
        for (const text of [source, lib]) {
            expect(text).toContain('data-nuke-initial-open');
            expect(text).toContain('hasAttribute');
            expect(text).toContain('initialTopSelection');
            expect(text).toContain('componentDidMount');
            expect(text).toContain('theia-notebook-cell-code');
            expect(text).toContain('theia-notebook-cell-markdown');
        }
    });

    it('shares Workbench global emitter subscriptions and avoids per-cell mount work', () => {
        const codeCell = readWorkbench('cells/notebook-workbench-code-cell.tsx');
        expect(codeCell).toContain('subscribeExecutionState');
        expect(codeCell).toContain('subscribeStatusBarRefresh');
        expect(codeCell).toContain('executionSubscriptionGroups');
        expect(codeCell).toContain('statusBarSubscriptionGroups');
        expect(codeCell).toContain('workbenchCodeWrapping={codeWrapping}');
        expect(codeCell).not.toContain('cell.editorOptions =');
        expect(codeCell).not.toContain('new ResizeObserver');
        expect(codeCell).toContain('statusBarItems.length > 0');
        expect(codeCell).toContain('hasOutputs &&');
        const outputs = readWorkbench('outputs/notebook-workbench-output-view.tsx');
        expect(outputs).toContain('subscribeResultsChange');
        expect(outputs).toContain('resultsChangeGroups');
    });

    it('memoizes outline rows/model and defers heavy shell work outside first paint', () => {
        const outline = readWorkbench('outline/notebook-workbench-outline-pane.tsx');
        expect(outline).toContain('OutlineRowItem');
        expect(outline).toContain('areOutlineRowItemsEqual');
        expect(outline).toContain('CachedOutlineRowElement');
        expect(outline).toContain('sameOutlineRowSignature');
        expect(outline).toContain('outlineRowElements');
        expect(outline).toContain('deferRows');
        expect(outline).toContain('rowsReady');
        expect(outline).toContain('scheduleContent');
        expect(outline).toContain('scheduleSelection');
        expect(outline).not.toContain('context.layout?.subscribe?.(bump)');
        expect(outline).toContain('React.memo');
        const shell = readWorkbench('notebook-workbench-shell.tsx');
        expect(shell).toContain('initialOutlineDeferRef');
        expect(shell).toContain('ResizeObserver');
        expect(shell).toContain('borderBoxSize');
        expect(shell).not.toContain('applyWidth();');
        const toolbar = readWorkbench('notebook-workbench-toolbar.tsx');
        expect(toolbar).toContain('borderBoxSize');
        expect(toolbar).toContain('const onResize');
        expect(toolbar).not.toContain('        measure();\n        if (typeof ResizeObserver');
        expect(toolbar).toContain('React.memo(WorkbenchNotebookMainToolbarView)');
        const inspector = readWorkbench('inspector/notebook-workbench-inspector-pane.tsx');
        expect(inspector).toContain('scheduleDeferred');
        expect(inspector).toContain('React.memo(NotebookWorkbenchInspectorPaneView)');
        const cellsCss = readWorkbench('notebook-workbench-cells.css');
        expect(cellsCss).not.toMatch(/transition:\s*\n\s*border-color/);
        expect(cellsCss).toContain('content-visibility: auto');
        expect(cellsCss).toContain('contain-intrinsic-size: auto 132px');
        expect(cellsCss).toContain('content-visibility: visible');
        expect(cellsCss).toContain('theia-notebook-cell-has-editor');
        expect(readWorkbench('outline/notebook-workbench-outline.css')).not.toContain('transition: background-color');
    });
});
