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

const mocks = vi.hoisted(() => ({
    imageServiceToken: Symbol('NotebookMarkdownImageService')
}));

vi.mock('@theia/notebook/lib/browser/view/notebook-markdown-cell-view', () => ({
    NotebookMarkdownCellRenderer: class NotebookMarkdownCellRenderer {}
}));
vi.mock('@theia/notebook/lib/browser/view/notebook-cell-editor', () => ({
    CellEditor: class CellEditor {}
}));
vi.mock('@theia/notebook/lib/browser/view/notebook-cell-list-view', () => ({
    observeCellHeight: () => undefined
}));
vi.mock('@theia/core/lib/common/markdown-rendering/markdown-string', () => ({
    MarkdownStringImpl: class MarkdownStringImpl {
        constructor(public value: string) {}
    }
}));
vi.mock('nuke-essentials/lib/theme/browser/components', () => ({
    Tooltip: (props: { children?: unknown }) => props.children
}));
vi.mock('./notebook-markdown-math', () => ({
    withNotebookMath: (renderer: unknown) => renderer
}));
vi.mock('./notebook-markdown-image-renderer', () => ({
    NotebookMarkdownImageCellRuntime: class NotebookMarkdownImageCellRuntime {}
}));
vi.mock('./notebook-markdown-image-dialog', () => ({
    reviewAndInsertMarkdownImage: vi.fn()
}));
vi.mock('./notebook-markdown-image-service', () => ({
    NotebookMarkdownImageService: mocks.imageServiceToken
}));

import { Container } from '@theia/core/shared/inversify';
import { WorkbenchMarkdownRenderer } from './notebook-workbench-markdown-renderer';

describe('WorkbenchMarkdownRenderer optional image service injection', () => {
    it('resolves the optional NotebookMarkdownImageService property through inversify when bound', () => {
        const service = { marker: 'service' };
        const container = new Container();
        container.bind(mocks.imageServiceToken).toConstantValue(service);
        container.bind(WorkbenchMarkdownRenderer).toSelf();
        const renderer = container.get(WorkbenchMarkdownRenderer) as unknown as {
            readonly notebookMarkdownImageService?: unknown;
        };
        expect(renderer.notebookMarkdownImageService).toBe(service);
    });

    it('leaves the optional property undefined when the coordinator has not bound the service', () => {
        const container = new Container();
        container.bind(WorkbenchMarkdownRenderer).toSelf();
        const renderer = container.get(WorkbenchMarkdownRenderer) as unknown as {
            readonly notebookMarkdownImageService?: unknown;
        };
        expect(renderer.notebookMarkdownImageService).toBeUndefined();
    });
});
