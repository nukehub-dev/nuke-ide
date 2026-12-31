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

function instrumentSynchronizations(tracker: NotebookDocumentIdentityTracker): { calls: number; cellsVisited: number } {
    const counters = { calls: 0, cellsVisited: 0 };
    const original = tracker.syncModelSources.bind(tracker);
    tracker.syncModelSources = (notebook) => {
        counters.calls += 1;
        counters.cellsVisited += notebook.cells.length;
        original(notebook);
    };
    return counters;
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

    it('captures detached source versions with one full synchronization for ten-cell and whole-model requests', () => {
        for (const total of [100, 500, 1000]) {
            for (const requestedCount of [10, total]) {
                const cells = Array.from({ length: total }, (_, handle) => {
                    const heading = handle === 0 || (requestedCount === 10 && handle === 10);
                    return cell(
                        handle,
                        heading ? `## Heading ${handle}` : `value_${handle} = ${handle}`,
                        {},
                        heading ? 'markdown' : 'python'
                    );
                });
                const notebook = model(`file:///workspace/size-${total}-${requestedCount}.ipynb`, cells);
                const tracker = new NotebookDocumentIdentityTracker();
                tracker.syncModelSources(notebook);
                const counters = instrumentSynchronizations(tracker);
                const requested = cells.slice(0, requestedCount).map((entry) => entry.handle);

                const result = tracker.captureSourceVersions(notebook, requested);

                expect(result.ok).toBe(true);
                if (!result.ok) {
                    throw new Error(`expected snapshot, got ${result.reason}`);
                }
                expect(counters.calls).toBe(1);
                expect(counters.cellsVisited).toBe(total);
                expect(result.documentRevision).toBe(1);
                expect(Object.isFrozen(result)).toBe(true);
                expect('cells' in result).toBe(false);
                expect('versions' in result).toBe(false);
                for (const handle of requested) {
                    expect(result.getCellSourceVersion(handle)).toBe(1);
                }
                if (requestedCount < total) {
                    expect(result.getCellSourceVersion(cells[requestedCount].handle)).toBeUndefined();
                }
            }
        }
    });

    it('rejects invalid, duplicate, missing and disposed handles as controlled integrity failures', () => {
        const tracker = new NotebookDocumentIdentityTracker();
        const notebook = model('file:///workspace/integrity.ipynb', [cell(1, 'a = 1'), cell(2, 'b = 2')]);
        tracker.syncModelSources(notebook);
        const counters = instrumentSynchronizations(tracker);

        const initial = tracker.captureSourceVersions(notebook, [1, 2]);
        expect(initial.ok).toBe(true);
        if (!initial.ok) {
            return;
        }
        expect(Object.isFrozen(initial)).toBe(true);
        expect('versions' in initial).toBe(false);
        expect('cells' in initial).toBe(false);
        expect(counters).toEqual({ calls: 1, cellsVisited: 2 });
        expect(initial.getCellSourceVersion(1)).toBe(1);
        expect(initial.getCellSourceVersion(999)).toBeUndefined();

        notebook.cells[0].source = 'a = 10';
        expect(initial.documentRevision).toBe(1);
        expect(initial.getCellSourceVersion(1)).toBe(1);
        const fresh = tracker.captureSourceVersions(notebook, [1, 2]);
        expect(fresh.ok).toBe(true);
        if (fresh.ok) {
            expect(fresh.documentRevision).toBe(2);
            expect(fresh.getCellSourceVersion(1)).toBe(2);
            expect(fresh.getCellSourceVersion(2)).toBe(1);
            expect(initial.documentRevision).toBe(1);
            expect(initial.getCellSourceVersion(1)).toBe(1);
        }

        for (const invalid of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
            expect(tracker.captureSourceVersions(notebook, [invalid])).toMatchObject({ ok: false, reason: 'invalid-handle' });
        }
        expect(tracker.captureSourceVersions(notebook, [1, 1])).toMatchObject({ ok: false, reason: 'duplicate-handle' });
        expect(tracker.captureSourceVersions(notebook, [999])).toMatchObject({ ok: false, reason: 'missing-handle' });

        const duplicateModel = model('file:///workspace/duplicate.ipynb', [cell(7, 'same'), cell(7, 'same')]);
        expect(tracker.captureSourceVersions(duplicateModel, [7])).toMatchObject({ ok: false, reason: 'duplicate-handle' });

        notebook.cells.splice(1, 1);
        expect(tracker.captureSourceVersions(notebook, [2])).toMatchObject({ ok: false, reason: 'disposed-handle' });
    });

    it('keeps event-driven increments even when edited text returns to an earlier value', () => {
        const tracker = new NotebookDocumentIdentityTracker();
        const notebook = model('file:///workspace/restore.ipynb', [cell(1, 'x = 1')]);
        tracker.syncModelSources(notebook);
        const beforeRevision = tracker.getDocumentRevision(notebook);
        const beforeVersion = tracker.getCellSourceVersion(notebook, 1);

        tracker.applyModelContentEvents(notebook, [{ kind: NotebookCellsChangeType.ChangeCellContent, index: 0 }]);
        expect(tracker.getCellSourceVersion(notebook, 1)).toBeGreaterThan(beforeVersion);
        expect(tracker.getDocumentRevision(notebook)).toBeGreaterThan(beforeRevision);

        const editedRevision = tracker.getDocumentRevision(notebook);
        const editedVersion = tracker.getCellSourceVersion(notebook, 1);
        notebook.cells[0].source = 'x = 2';
        tracker.recordCellContentChange(notebook, 1);
        notebook.cells[0].source = 'x = 1';
        tracker.recordCellContentChange(notebook, 1);
        expect(tracker.getCellSourceVersion(notebook, 1)).toBeGreaterThan(editedVersion + 1);
        expect(tracker.getDocumentRevision(notebook)).toBeGreaterThan(editedRevision + 1);

        const metadataRevision = tracker.getDocumentRevision(notebook);
        const metadataVersion = tracker.getCellSourceVersion(notebook, 1);
        tracker.applyModelContentEvents(notebook, [
            { kind: NotebookCellsChangeType.Output, index: 0 },
            { kind: NotebookCellsChangeType.OutputItem, index: 0 },
            { kind: NotebookCellsChangeType.ChangeCellMetadata, index: 0 },
            { kind: NotebookCellsChangeType.ChangeCellInternalMetadata, index: 0 }
        ]);
        expect(tracker.getDocumentRevision(notebook)).toBe(metadataRevision);
        expect(tracker.getCellSourceVersion(notebook, 1)).toBe(metadataVersion);
    });
});
