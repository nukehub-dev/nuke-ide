// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { describe, expect, it } from 'vitest';
import { CellKind, NotebookCellsChangeType } from '@theia/notebook/lib/common';
import {
    NotebookDocumentIdentityTracker,
    createCellRef,
    createDocumentRef,
    extractCellId,
    getModelId,
    readCellSource
} from './notebook-document-identity';
import type { NotebookCellIdentityLike, NotebookModelIdentityLike } from './notebook-document-identity';

interface FakeCell extends NotebookCellIdentityLike {
    handle: number;
    source: string;
    language: string;
    cellKind: number;
    metadata: Record<string, unknown>;
}

function cell(handle: number, source: string, metadata: Record<string, unknown> = {}, language = 'python'): FakeCell {
    return { handle, source, metadata, language, cellKind: CellKind.Code };
}

function model(uri: string, cells: FakeCell[]): NotebookModelIdentityLike & { cells: FakeCell[] } {
    return { uri: { toString: () => uri }, cells };
}

describe('notebook document identity', () => {
    it('assigns a fresh model id per model instance and keeps it stable for that instance', () => {
        const first = model('file:///workspace/demo.ipynb', []);
        const second = model('file:///workspace/demo.ipynb', []);

        const firstId = getModelId(first);
        expect(getModelId(first)).toBe(firstId);
        const secondId = getModelId(second);
        expect(secondId).not.toBe(firstId);

        const firstRef = createDocumentRef('workspace-a', first);
        const secondRef = createDocumentRef('workspace-a', second);
        expect(firstRef.modelId).toBe(firstId);
        expect(secondRef.modelId).toBe(secondId);
        expect(firstRef.uri).toBe('file:///workspace/demo.ipynb');
        expect(firstRef.workspaceId).toBe('workspace-a');
        expect(firstRef.revision).toBe(1);
        expect(secondRef.revision).toBe(1);
    });

    it('creates cell refs from handle, optional document cell id and explicit source version', () => {
        const withId: NotebookCellIdentityLike = { handle: 7, metadata: { id: 'abc-123' }, source: 'x = 1' };
        const withCellId: NotebookCellIdentityLike = { handle: 8, metadata: { cellId: 'cell-8' }, text: 'y = 2' };
        const withoutId: NotebookCellIdentityLike = { handle: 9, metadata: {}, source: '' };

        expect(extractCellId(withId)).toBe('abc-123');
        expect(extractCellId(withCellId)).toBe('cell-8');
        expect(extractCellId(withoutId)).toBeUndefined();
        expect(readCellSource(withCellId)).toBe('y = 2');
        expect(createCellRef(withId, 3)).toEqual({ cellId: 'abc-123', handle: 7, sourceVersion: 3 });
        expect(createCellRef(withCellId, 5)).toEqual({ cellId: 'cell-8', handle: 8, sourceVersion: 5 });
        expect(createCellRef(withoutId, 1)).toEqual({ handle: 9, sourceVersion: 1 });
        expect(createCellRef(withoutId, 1)).not.toHaveProperty('index');
    });

    it('tracks source versions and document revisions across cell edits', () => {
        const tracker = new NotebookDocumentIdentityTracker();
        const notebook = model('file:///workspace/demo.ipynb', [cell(1, 'a = 1'), cell(2, 'b = 2')]);

        const initialRef = tracker.getDocumentRef('ws', notebook);
        expect(initialRef.revision).toBe(1);
        tracker.syncModelSources(notebook);
        expect(tracker.getCellSourceVersion(notebook, 1)).toBe(1);
        expect(tracker.getCellSourceVersion(notebook, 2)).toBe(1);
        expect(tracker.getDocumentRevision(notebook)).toBe(1);

        const firstCellRef = tracker.createCellRefForHandle(notebook, 1)!;
        expect(firstCellRef).toEqual({ handle: 1, sourceVersion: 1 });
        expect(tracker.isCellRefCurrent(notebook, firstCellRef)).toBe(true);

        // Editing one cell bumps only its source version and the document revision.
        notebook.cells[0].source = 'a = 10';
        tracker.syncModelSources(notebook);
        expect(tracker.getCellSourceVersion(notebook, 1)).toBe(2);
        expect(tracker.getCellSourceVersion(notebook, 2)).toBe(1);
        expect(tracker.getDocumentRevision(notebook)).toBe(2);
        expect(tracker.getDocumentRef('ws', notebook).revision).toBe(2);
        expect(tracker.isCellRefStale(notebook, firstCellRef)).toBe(true);
        expect(tracker.getCellStaleReason(notebook, firstCellRef)).toBe('edited');
        expect(tracker.getCellSourceVersion(notebook, 2)).toBe(1);
    });

    it('keeps cell refs valid when cells move and marks removed cells stale', () => {
        const tracker = new NotebookDocumentIdentityTracker();
        const notebook = model('file:///workspace/demo.ipynb', [cell(1, 'first'), cell(2, 'second')]);
        tracker.syncModelSources(notebook);
        const secondRef = tracker.createCellRefForHandle(notebook, 2)!;

        // Move second cell to the first position; handle and source version remain stable.
        const [moved] = notebook.cells.splice(1, 1);
        notebook.cells.unshift(moved);
        tracker.applyModelContentEvents(notebook, [{ kind: NotebookCellsChangeType.Move }]);
        expect(tracker.isCellRefCurrent(notebook, secondRef)).toBe(true);
        expect(tracker.createCellRefForHandle(notebook, 2)).toEqual(secondRef);
        expect(tracker.getDocumentRevision(notebook)).toBeGreaterThan(1);

        // Removing the cell makes its reference stale with reason removed.
        notebook.cells.splice(0, 1);
        tracker.syncModelSources(notebook);
        expect(tracker.isCellRefCurrent(notebook, secondRef)).toBe(false);
        expect(tracker.getCellStaleReason(notebook, secondRef)).toBe('removed');
    });

    it('applies model content events without treating output or metadata edits as source changes', () => {
        const tracker = new NotebookDocumentIdentityTracker();
        const notebook = model('file:///workspace/demo.ipynb', [cell(1, 'x = 1'), cell(2, 'y = 2')]);
        tracker.syncModelSources(notebook);
        const ref = tracker.createCellRefForHandle(notebook, 1)!;
        const beforeRevision = tracker.getDocumentRevision(notebook);

        tracker.applyModelContentEvents(notebook, [
            { kind: NotebookCellsChangeType.Output },
            { kind: NotebookCellsChangeType.OutputItem },
            { kind: NotebookCellsChangeType.ChangeCellMetadata },
            { kind: NotebookCellsChangeType.ChangeCellInternalMetadata }
        ]);
        expect(tracker.getCellSourceVersion(notebook, 1)).toBe(1);
        expect(tracker.getDocumentRevision(notebook)).toBe(beforeRevision);
        expect(tracker.isCellRefCurrent(notebook, ref)).toBe(true);

        notebook.cells[0].source = 'x = 2';
        tracker.applyModelContentEvents(notebook, [{ kind: NotebookCellsChangeType.ChangeCellContent, index: 0 }]);
        expect(tracker.getCellSourceVersion(notebook, 1)).toBe(2);
        expect(tracker.getDocumentRevision(notebook)).toBeGreaterThan(beforeRevision);
        expect(tracker.isCellRefStale(notebook, ref)).toBe(true);
        expect(tracker.isCellRefCurrent(notebook, tracker.createCellRefForHandle(notebook, 1)!)).toBe(true);
    });

    it('increments the cell version on explicit content changes and cell id changes', () => {
        const tracker = new NotebookDocumentIdentityTracker();
        const notebook = model('file:///workspace/demo.ipynb', [cell(3, 'z', { id: 'stable-id' })]);
        tracker.syncModelSources(notebook);
        const ref = tracker.createCellRefForHandle(notebook, 3)!;
        expect(ref).toEqual({ cellId: 'stable-id', handle: 3, sourceVersion: 1 });

        notebook.cells[0].source = 'z = 3';
        tracker.recordCellContentChange(notebook, 3);
        expect(tracker.getCellSourceVersion(notebook, 3)).toBe(2);
        expect(tracker.isCellRefStale(notebook, ref)).toBe(true);

        notebook.cells[0].metadata = { id: 'different-id' };
        const next = tracker.createCellRefForHandle(notebook, 3)!;
        expect(next.cellId).toBe('different-id');
        expect(tracker.isCellRefCurrent(notebook, next)).toBe(true);
    });
});
