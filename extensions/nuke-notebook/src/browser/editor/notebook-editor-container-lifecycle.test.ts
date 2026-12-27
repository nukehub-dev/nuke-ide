// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
    contextToken: Symbol('NotebookWorkbenchContext'),
    contexts: [] as Array<{ dispose: ReturnType<typeof vi.fn> }>,
    widgets: [] as Array<Record<string, any>>,
    widgetIndex: 0
}));

vi.mock('../workbench/notebook-workbench-context', () => ({
    NotebookWorkbenchContext: harness.contextToken
}));
vi.mock('@theia/notebook/lib/browser/notebook-editor-widget', () => ({
    createNotebookEditorWidgetContainer: vi.fn(() => {
        const context = { dispose: vi.fn() };
        harness.contexts.push(context);
        const bindings = new Map<unknown, unknown>();
        return {
            bind: (token: unknown) => ({
                toSelf: () => ({
                    inSingletonScope: () => {
                        bindings.set(token, context);
                    }
                })
            }),
            rebind: () => ({
                to: () => ({
                    inSingletonScope: () => undefined
                })
            }),
            get: (token: unknown) => {
                if (token === harness.contextToken) {
                    return bindings.get(token) ?? context;
                }
                return harness.widgets[harness.widgetIndex++];
            }
        };
    }),
    NotebookEditorWidget: class NotebookEditorWidget {}
}));
vi.mock('@theia/notebook/lib/browser/view/notebook-main-toolbar', () => ({
    NotebookMainToolbarRenderer: class NotebookMainToolbarRenderer {}
}));
vi.mock('@theia/notebook/lib/browser/view/notebook-cell-toolbar-factory', () => ({
    NotebookCellToolbarFactory: class NotebookCellToolbarFactory {}
}));
vi.mock('@theia/notebook/lib/browser/view/notebook-markdown-cell-view', () => ({ NotebookMarkdownCellRenderer: class {} }));
vi.mock('../workbench/cells/notebook-workbench-markdown-renderer', () => ({
    WorkbenchMarkdownRenderer: class {},
    SafeClassicMarkdownCellRenderer: class {}
}));
vi.mock('./notebook-workbench-editor-widget', () => ({ WorkbenchEditorWidget: class {} }));
vi.mock('@theia/notebook/lib/browser/view/notebook-code-cell-view', () => ({
    NotebookCodeCellRenderer: class NotebookCodeCellRenderer {}
}));
vi.mock('../workbench/notebook-workbench-toolbar', () => ({
    WorkbenchNotebookMainToolbarRenderer: class WorkbenchNotebookMainToolbarRenderer {}
}));
vi.mock('../workbench/notebook-workbench-cell-toolbar-factory', () => ({
    WorkbenchNotebookCellToolbarFactory: class WorkbenchNotebookCellToolbarFactory {}
}));
vi.mock('../workbench/cells/notebook-workbench-code-cell-renderer', () => ({
    WorkbenchNotebookCodeCellRenderer: class WorkbenchNotebookCodeCellRenderer {}
}));

import { NOTEBOOK_VIEW_TYPE } from '../../common/nuke-notebook-protocol';
import { createNukeNotebookEditorWidget } from './notebook-editor-container';

function createFakeWidget() {
    const listeners = new Set<() => void>();
    const widget: Record<string, any> = {
        isDisposed: false,
        onDidDispose: vi.fn((listener: () => void) => {
            listeners.add(listener);
            return {
                dispose: () => {
                    listeners.delete(listener);
                }
            };
        }),
        fireDispose(): void {
            if (widget.isDisposed) {
                return;
            }
            widget.isDisposed = true;
            for (const listener of Array.from(listeners)) {
                listener();
            }
            listeners.clear();
        }
    };
    return widget;
}

function createWidget(notebookType: string, mode: 'classic' | 'workbench') {
    const widget = createFakeWidget();
    harness.widgets.push(widget);
    const props = { notebookType } as never;
    const editor = createNukeNotebookEditorWidget({} as never, props, mode);
    return { widget, editor };
}

describe('notebook editor container Workbench context lifecycle', () => {
    it('disposes the editor-local Workbench context when that widget closes', () => {
        harness.contexts.length = 0;
        harness.widgets.length = 0;
        harness.widgetIndex = 0;

        const first = createWidget(NOTEBOOK_VIEW_TYPE, 'workbench');
        const second = createWidget(NOTEBOOK_VIEW_TYPE, 'workbench');
        expect(harness.contexts).toHaveLength(2);
        expect(first.widget.onDidDispose).toHaveBeenCalledTimes(1);
        expect(second.widget.onDidDispose).toHaveBeenCalledTimes(1);

        first.widget.fireDispose();
        expect(harness.contexts[0].dispose).toHaveBeenCalledTimes(1);
        expect(harness.contexts[1].dispose).not.toHaveBeenCalled();

        second.widget.fireDispose();
        expect(harness.contexts[0].dispose).toHaveBeenCalledTimes(1);
        expect(harness.contexts[1].dispose).toHaveBeenCalledTimes(1);
    });

    it('does not bind or register a Workbench context cleanup for Classic or other notebook types', () => {
        harness.contexts.length = 0;
        harness.widgets.length = 0;
        harness.widgetIndex = 0;

        const classic = createWidget(NOTEBOOK_VIEW_TYPE, 'classic');
        const otherType = createWidget('text', 'workbench');
        expect(classic.widget.onDidDispose).not.toHaveBeenCalled();
        expect(otherType.widget.onDidDispose).not.toHaveBeenCalled();
        classic.widget.fireDispose();
        otherType.widget.fireDispose();
        expect(harness.contexts).toHaveLength(2);
        expect(harness.contexts.every((context) => context.dispose.mock.calls.length === 0)).toBe(true);
    });

    it('disposes a Workbench context immediately if the resolved widget is already disposed', () => {
        harness.contexts.length = 0;
        harness.widgets.length = 0;
        harness.widgetIndex = 0;

        const widget = createFakeWidget();
        widget.isDisposed = true;
        harness.widgets.push(widget);
        createNukeNotebookEditorWidget({} as never, { notebookType: NOTEBOOK_VIEW_TYPE } as never, 'workbench');

        expect(widget.onDidDispose).not.toHaveBeenCalled();
        expect(harness.contexts).toHaveLength(1);
        expect(harness.contexts[0].dispose).toHaveBeenCalledTimes(1);
    });
});
