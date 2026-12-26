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

import { describe, expect, it, vi } from 'vitest';

vi.mock('nuke-essentials/lib/theme/browser/components', () => ({
    Tooltip: (props: { children?: unknown }) => props.children
}));
vi.mock('@theia/notebook/lib/browser/view/notebook-cell-editor', () => ({
    CellEditor: () => null
}));

import type { NotebookCellModel } from '@theia/notebook/lib/browser/view-model/notebook-cell-model';
import type { NotebookModel } from '@theia/notebook/lib/browser/view-model/notebook-model';
import type { NotebookWorkbenchContext } from '../notebook-workbench-context';
import type { NotebookOutputRecord } from '../../results/notebook-results-service';
import {
    areWorkbenchCodeCellPropsEqual,
    subscribeWorkbenchCellOutputs,
    subscribeWorkbenchCellSelection,
    subscribeWorkbenchCellViewState
} from './notebook-workbench-code-cell';
import type { WorkbenchCodeCellProps } from './notebook-workbench-code-cell';
import { areWorkbenchCellOutputsPropsEqual, areWorkbenchOutputItemPropsEqual } from '../outputs/notebook-workbench-output-view';
import type { WorkbenchCellOutputsProps, WorkbenchOutputItemProps } from '../outputs/notebook-workbench-output-view';

function makeRecord(): NotebookOutputRecord {
    return {
        identity: { documentKey: 'doc-1', cellHandle: 3, outputId: 'out-1' },
        documentKey: 'doc-1',
        cellHandle: 3,
        outputId: 'out-1',
        cellIndex: 0,
        cellLabel: 'Cell 1',
        cellKind: 0,
        primaryMime: 'text/plain',
        mimeTypes: ['text/plain'],
        items: [],
        bundle: { items: [], outputType: 'stream' },
        projection: {
            kind: 'text',
            mime: 'text/plain',
            text: 'result',
            byteLength: 6,
            previewByteLength: 6,
            displayTruncated: false,
            outputLimited: false
        },
        workspaceTrusted: true
    };
}

describe('workbench handle-scoped subscriptions', () => {
    it('prefers handle-scoped output, selection and view-state events over global fallbacks', () => {
        const listener = vi.fn();
        const scopedOutput = vi.fn(() => ({ dispose: vi.fn() }));
        const scopedSelection = vi.fn(() => ({ dispose: vi.fn() }));
        const scopedViewState = vi.fn(() => ({ dispose: vi.fn() }));
        const globalOutput = vi.fn(() => ({ dispose: vi.fn() }));
        const globalSelection = vi.fn(() => ({ dispose: vi.fn() }));
        const globalViewState = vi.fn(() => ({ dispose: vi.fn() }));
        const context = {
            onDidChangeOutputsForCell: scopedOutput,
            onDidChangeOutputs: globalOutput,
            onDidChangeSelectionForCell: scopedSelection,
            onDidChangeSelection: globalSelection,
            onDidChangeViewStateForCell: scopedViewState,
            onDidChangeViewState: globalViewState
        } as unknown as NotebookWorkbenchContext;

        subscribeWorkbenchCellOutputs(context, 9, listener);
        subscribeWorkbenchCellSelection(context, 9, listener);
        subscribeWorkbenchCellViewState(context, 9, listener);

        expect(scopedOutput).toHaveBeenCalledWith(9, listener);
        expect(scopedSelection).toHaveBeenCalledWith(9, listener);
        expect(scopedViewState).toHaveBeenCalledWith(9, listener);
        expect(globalOutput).not.toHaveBeenCalled();
        expect(globalSelection).not.toHaveBeenCalled();
        expect(globalViewState).not.toHaveBeenCalled();
    });

    it('falls back to legacy global events for lightweight hosts', () => {
        const listener = vi.fn();
        const globalOutput = vi.fn(() => ({ dispose: vi.fn() }));
        const globalSelection = vi.fn(() => ({ dispose: vi.fn() }));
        const globalViewState = vi.fn(() => ({ dispose: vi.fn() }));
        const context = {
            onDidChangeOutputs: globalOutput,
            onDidChangeSelection: globalSelection,
            onDidChangeViewState: globalViewState
        } as unknown as NotebookWorkbenchContext;

        subscribeWorkbenchCellOutputs(context, 9, listener);
        subscribeWorkbenchCellSelection(context, 9, listener);
        subscribeWorkbenchCellViewState(context, 9, listener);

        expect(globalOutput).toHaveBeenCalledWith(listener);
        expect(globalSelection).toHaveBeenCalledWith(listener);
        expect(globalViewState).toHaveBeenCalledWith(listener);
    });
});

describe('workbench memo comparators', () => {
    it('keeps code cell props stable when only selection changes elsewhere and compares changed cells', () => {
        const cell = { handle: 3 } as unknown as NotebookCellModel;
        const model = {} as unknown as NotebookModel;
        const context = {} as unknown as NotebookWorkbenchContext;
        const base: WorkbenchCodeCellProps = {
            notebookModel: model,
            cell,
            handle: 3,
            context,
            monacoServices: {} as never,
            notebookViewModel: {} as never,
            notebookContextManager: {} as never,
            notebookCellEditorService: {} as never,
            notebookViewportService: undefined,
            fontInfo: undefined,
            commandRegistry: {} as never,
            executionStateService: undefined,
            notebookCellStatusBarService: undefined,
            labelParser: undefined,
            persistentActions: undefined
        };
        expect(areWorkbenchCodeCellPropsEqual(base, { ...base })).toBe(true);
        expect(areWorkbenchCodeCellPropsEqual(base, { ...base, cell: { handle: 4 } as unknown as NotebookCellModel })).toBe(false);
        expect(areWorkbenchCodeCellPropsEqual(base, { ...base, context: {} as unknown as NotebookWorkbenchContext })).toBe(false);
    });

    it('keeps output item and cell outputs props stable for unaffected records', () => {
        const record = makeRecord();
        const context = {} as unknown as NotebookWorkbenchContext;
        const cell = { handle: 3 } as unknown as NotebookCellModel;
        const item: WorkbenchOutputItemProps = {
            context,
            record,
            outputIndex: 0,
            outputCount: 1,
            selected: false,
            pinnedPin: undefined
        };
        expect(areWorkbenchOutputItemPropsEqual(item, { ...item })).toBe(true);
        expect(areWorkbenchOutputItemPropsEqual(item, { ...item, selected: true })).toBe(false);

        const outputs: WorkbenchCellOutputsProps = {
            context,
            cell,
            records: [record],
            hasRawOutputs: true,
            outputVisible: true,
            onShowOutputs: () => undefined
        };
        expect(areWorkbenchCellOutputsPropsEqual(outputs, { ...outputs })).toBe(true);
        expect(areWorkbenchCellOutputsPropsEqual(outputs, { ...outputs, records: [makeRecord()] })).toBe(false);
        expect(areWorkbenchCellOutputsPropsEqual(outputs, { ...outputs, outputVisible: false })).toBe(false);
    });
});
