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

vi.mock('./workbench/notebook-workbench-toolbar', () => ({
    WorkbenchNotebookMainToolbarRenderer: class WorkbenchNotebookMainToolbarRenderer {}
}));
vi.mock('./workbench/notebook-workbench-cell-toolbar-factory', () => ({
    WorkbenchNotebookCellToolbarFactory: class WorkbenchNotebookCellToolbarFactory {}
}));
vi.mock('./workbench/notebook-workbench-context', () => ({
    NotebookWorkbenchContext: Symbol('NotebookWorkbenchContext')
}));
vi.mock('./workbench/cells/notebook-workbench-code-cell-renderer', () => ({
    WorkbenchNotebookCodeCellRenderer: class WorkbenchNotebookCodeCellRenderer {}
}));
vi.mock('@theia/notebook/lib/browser/view/notebook-markdown-cell-view', () => ({ NotebookMarkdownCellRenderer: class {} }));
vi.mock('./workbench/cells/notebook-workbench-markdown-renderer', () => ({
    WorkbenchMarkdownRenderer: class {},
    SafeClassicMarkdownCellRenderer: class {}
}));
vi.mock('./editor/notebook-workbench-editor-widget', () => ({ WorkbenchEditorWidget: class {} }));
vi.mock('@theia/notebook/lib/browser/view/notebook-code-cell-view', () => ({
    NotebookCodeCellRenderer: Symbol('NotebookCodeCellRenderer')
}));
vi.mock('@theia/notebook/lib/browser/notebook-editor-widget', () => ({
    createNotebookEditorWidgetContainer: vi.fn(),
    NotebookEditorWidget: class NotebookEditorWidget {}
}));
vi.mock('@theia/notebook/lib/browser/view/notebook-main-toolbar', () => ({
    NotebookMainToolbarRenderer: Symbol('NotebookMainToolbarRenderer')
}));
vi.mock('@theia/notebook/lib/browser/view/notebook-cell-toolbar-factory', () => ({
    NotebookCellToolbarFactory: Symbol('NotebookCellToolbarFactory')
}));

import { NOTEBOOK_VIEW_TYPE } from '../common/nuke-notebook-protocol';
import {
    NukeNotebookPreferenceSchema,
    NOTEBOOK_INTERFACE_PREFERENCE,
    resolveNotebookInterfaceMode
} from './notebook-workbench-preferences';
import { configureNotebookEditorContainer } from './editor/notebook-editor-container';
import { NotebookMainToolbarRenderer } from '@theia/notebook/lib/browser/view/notebook-main-toolbar';
import { NotebookCellToolbarFactory } from '@theia/notebook/lib/browser/view/notebook-cell-toolbar-factory';
import { NotebookCodeCellRenderer } from '@theia/notebook/lib/browser/view/notebook-code-cell-view';
import { WorkbenchNotebookMainToolbarRenderer } from './workbench/notebook-workbench-toolbar';
import { WorkbenchNotebookCellToolbarFactory } from './workbench/notebook-workbench-cell-toolbar-factory';
import { WorkbenchNotebookCodeCellRenderer } from './workbench/cells/notebook-workbench-code-cell-renderer';

describe('notebook interface preference', () => {
    it('declares workbench as the default with classic opt-out preserved', () => {
        const schema = NukeNotebookPreferenceSchema.properties[NOTEBOOK_INTERFACE_PREFERENCE];
        expect(schema.type).toBe('string');
        expect(schema.default).toBe('workbench');
        expect(schema.enum).toEqual(['classic', 'workbench']);
    });

    it('resolves unset and exact workbench values to workbench', () => {
        expect(resolveNotebookInterfaceMode(undefined)).toBe('workbench');
        expect(resolveNotebookInterfaceMode('workbench')).toBe('workbench');
    });

    it('preserves an exact classic preference', () => {
        expect(resolveNotebookInterfaceMode('classic')).toBe('classic');
    });

    it('falls back safely to classic for malformed or case-variant values', () => {
        expect(resolveNotebookInterfaceMode('WORKBENCH')).toBe('classic');
        expect(resolveNotebookInterfaceMode('Workbench')).toBe('classic');
        expect(resolveNotebookInterfaceMode('CLASSIC')).toBe('classic');
        expect(resolveNotebookInterfaceMode('other')).toBe('classic');
        expect(resolveNotebookInterfaceMode('')).toBe('classic');
        expect(resolveNotebookInterfaceMode(null)).toBe('classic');
        expect(resolveNotebookInterfaceMode(42)).toBe('classic');
    });
});

function fakeContainer() {
    const bound = new Map<unknown, { target: unknown; transient?: boolean }>();
    return {
        bound,
        rebind: vi.fn((token: unknown) => ({
            to: (target: unknown) => ({
                inSingletonScope: () => {
                    bound.set(token, { target });
                },
                inTransientScope: () => {
                    bound.set(token, { target, transient: true });
                }
            })
        }))
    };
}

describe('notebook editor container interface selection', () => {
    it('rebinds the Workbench renderers for standard notebooks in workbench mode', () => {
        const container = fakeContainer();
        configureNotebookEditorContainer(container as never, { notebookType: NOTEBOOK_VIEW_TYPE }, 'workbench');
        expect(container.bound.size).toBe(5);
        expect(container.bound.get(NotebookMainToolbarRenderer)?.target).toBe(WorkbenchNotebookMainToolbarRenderer);
        expect(container.bound.get(NotebookCellToolbarFactory)?.target).toBe(WorkbenchNotebookCellToolbarFactory);
        expect(container.bound.get(NotebookCodeCellRenderer)?.target).toBe(WorkbenchNotebookCodeCellRenderer);
    });

    it('keeps Classic layout stock except raw-HTML-safe Markdown rendering and leaves other notebook types untouched', () => {
        const classic = fakeContainer();
        configureNotebookEditorContainer(classic as never, { notebookType: NOTEBOOK_VIEW_TYPE }, 'classic');
        expect(classic.rebind).toHaveBeenCalledTimes(1);
        expect(classic.bound.size).toBe(1);

        const otherType = fakeContainer();
        configureNotebookEditorContainer(otherType as never, { notebookType: 'text' }, 'workbench');
        expect(otherType.rebind).not.toHaveBeenCalled();
    });
});
