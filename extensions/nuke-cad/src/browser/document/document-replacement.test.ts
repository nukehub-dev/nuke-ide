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

import { describe, expect, it } from 'vitest';
import { NUKE_CAD_SCHEMA_VERSION, type FeatureDef, type NukeCadDocument, type SketchDef } from '../../common/cad-document';
import { CadDocumentStore } from './cad-document-store';
import {
    CadDocumentReplacementCoordinator,
    decideSameFileOpen,
    prepareNativeDocument,
    type DocumentReplacementEvent
} from './document-replacement';

function minimalDoc(name = 'A', overrides: Partial<NukeCadDocument> = {}): NukeCadDocument {
    return {
        version: NUKE_CAD_SCHEMA_VERSION,
        name,
        parameters: {},
        datums: [{ id: 'datum-xy', kind: 'XY', name: 'XY' }],
        bodies: [{ id: 'body-1', name: 'Body 1' }],
        sketches: [],
        features: [],
        curves: [],
        ...overrides
    };
}

function sketch(id: string): SketchDef {
    return {
        id,
        name: id,
        datumId: 'datum-xy',
        primitives: [],
        constraints: [],
        dimensions: []
    };
}

function padFeature(id: string, sketchId: string): FeatureDef {
    return {
        id,
        name: id,
        type: 'pad',
        body: 'body-1',
        sketchId,
        params: { length: 1 },
        suppressed: false,
        dependsOn: []
    };
}

function makeStore(name = 'A'): CadDocumentStore {
    const store = new CadDocumentStore();
    expect(store.loadDocument(minimalDoc(name)).success).toBe(true);
    return store;
}

function stateSnapshot(store: CadDocumentStore): Record<string, unknown> {
    return {
        json: store.toJson(),
        uri: store.uri,
        dirty: store.dirty,
        revision: store.revision,
        epoch: store.documentEpoch,
        selection: store.selection,
        canUndo: store.canUndo,
        canRedo: store.canRedo,
        undoDescription: store.nextUndoDescription,
        redoDescription: store.nextRedoDescription
    };
}

describe('document replacement coordinator', () => {
    it('allocates request ids independently from document epoch and revision', () => {
        const store = makeStore();
        store.setUri('file:///work/A.nuke-cad');
        const coordinator = new CadDocumentReplacementCoordinator(store);

        const first = coordinator.beginRequest();
        expect(first.requestId).toBe('replacement-1');
        expect(first.sourceEpoch).toBe(store.documentEpoch);
        expect(first.sourceRevision).toBe(store.revision);
        expect(first.sourceUri).toBe('file:///work/A.nuke-cad');
        expect(first.requestId).not.toBe(String(store.documentEpoch));

        store.addParameter('width', 1);
        const second = coordinator.beginRequest();
        expect(second.requestId).toBe('replacement-2');
        expect(second.requestId).not.toBe(first.requestId);
        expect(second.sourceEpoch).toBe(store.documentEpoch);
        expect(second.sourceRevision).toBe(store.revision);
        expect(second.sourceRevision).toBe(first.sourceRevision + 1);

        store.loadDocument(minimalDoc('B'));
        const third = coordinator.beginRequest();
        expect(third.requestId).toBe('replacement-3');
        expect(third.sourceEpoch).toBe(first.sourceEpoch + 1);
        expect(coordinator.activeRequestId).toBeUndefined();
    });

    it('claims confirmed requests, survives same-document save URI changes, and goes stale on edits or replacements', () => {
        const store = makeStore();
        const coordinator = new CadDocumentReplacementCoordinator(store);
        const request = coordinator.beginRequest();

        expect(coordinator.isCurrent(request)).toBe(false);
        expect(coordinator.claimRequest(request)).toBe(true);
        expect(coordinator.activeRequestId).toBe(request.requestId);
        expect(coordinator.isCurrent(request)).toBe(true);
        const staleAfterEdit = coordinator.beginRequest();

        store.addBody('Edited');
        expect(coordinator.isCurrent(request)).toBe(false);
        expect(coordinator.claimRequest(staleAfterEdit)).toBe(false);
        expect(coordinator.isActive(request)).toBe(true);

        const store2 = makeStore();
        const coordinator2 = new CadDocumentReplacementCoordinator(store2);
        const saveRequest = coordinator2.beginRequest();
        expect(coordinator2.claimRequest(saveRequest)).toBe(true);
        store2.addParameter('width', 1);
        const beforeSave = coordinator2.beginRequest();
        expect(coordinator2.claimRequest(beforeSave)).toBe(true);
        const snapshot = store2.captureDocumentSnapshot()!;
        expect(store2.commitSavedSnapshot(snapshot, 'file:///work/saved.nuke-cad').success).toBe(true);
        expect(store2.revision).toBe(snapshot.revision);
        expect(coordinator2.isCurrent(beforeSave)).toBe(true);
        expect(store2.setParameter('width', 2).success).toBe(true);
        expect(coordinator2.isCurrent(beforeSave)).toBe(false);
    });

    it('keeps an active open when an unclaimed picker request is cancelled', () => {
        const store = makeStore();
        const coordinator = new CadDocumentReplacementCoordinator(store);
        const active = coordinator.beginRequest();
        expect(coordinator.claimRequest(active)).toBe(true);
        const events: DocumentReplacementEvent[] = [];
        const unsubscribe = coordinator.onEvent((event) => events.push(event));

        const picker = coordinator.beginRequest();
        expect(coordinator.cancelRequest(picker)).toBe(false);
        expect(events).toHaveLength(0);
        expect(coordinator.activeRequestId).toBe(active.requestId);
        expect(coordinator.isCurrent(active)).toBe(true);

        unsubscribe();
        expect(coordinator.cancelRequest(active)).toBe(true);
        expect(events).toHaveLength(0);
        expect(coordinator.isCurrent(active)).toBe(false);
    });

    it('lets a newer confirmed intent supersede an older request and emits only the active lifecycle events', () => {
        const store = makeStore();
        const coordinator = new CadDocumentReplacementCoordinator(store);
        const events: DocumentReplacementEvent[] = [];
        coordinator.onEvent((event) => events.push(event));
        const first = coordinator.beginRequest();
        expect(coordinator.claimRequest(first)).toBe(true);
        const second = coordinator.beginRequest();
        expect(coordinator.claimRequest(second)).toBe(true);

        expect(coordinator.isCurrent(first)).toBe(false);
        expect(coordinator.isActive(first)).toBe(false);
        expect(coordinator.discardRequest(first, 'stale', 'file:///work/first.nuke-cad')).toBe(false);
        expect(events).toHaveLength(0);
        expect(coordinator.isCurrent(second)).toBe(true);

        expect(coordinator.discardRequest(second, 'cancelled', 'file:///work/second.nuke-cad')).toBe(true);
        expect(coordinator.discardRequest(second, 'stale')).toBe(false);
        expect(coordinator.acceptRequest(second, { targetUri: 'file:///work/second.nuke-cad' })).toBe(false);
        expect(events).toEqual([
            {
                type: 'discarded',
                requestId: second.requestId,
                sourceEpoch: second.sourceEpoch,
                sourceRevision: second.sourceRevision,
                sourceUri: second.sourceUri,
                targetUri: 'file:///work/second.nuke-cad',
                reason: 'cancelled'
            }
        ]);

        const third = coordinator.beginRequest();
        expect(coordinator.claimRequest(third)).toBe(true);
        expect(coordinator.acceptRequest(third, { targetUri: 'file:///work/third.nuke-cad', outcome: 'refresh' })).toBe(true);
        expect(coordinator.acceptRequest(third)).toBe(false);
        expect(events[1]).toEqual({
            type: 'accepted',
            requestId: third.requestId,
            sourceEpoch: third.sourceEpoch,
            sourceRevision: third.sourceRevision,
            sourceUri: third.sourceUri,
            targetUri: 'file:///work/third.nuke-cad',
            outcome: 'refresh'
        });
    });

    it('prepares valid native candidates, including migrations, without installing or retaining caller state', () => {
        const input = minimalDoc('Prepared', { sketches: [sketch('s1')], features: [padFeature('pad1', 's1')] });
        const store = makeStore();
        const before = stateSnapshot(store);

        const prepared = prepareNativeDocument(input);

        expect(prepared.ok).toBe(true);
        if (!prepared.ok) {
            throw new Error(prepared.error);
        }
        expect(prepared.candidate.document.name).toBe('Prepared');
        expect(prepared.candidate.migratedFrom).toBeUndefined();
        expect(prepared.candidate.json).toBe(JSON.stringify(prepared.candidate.document, null, 2));
        expect(stateSnapshot(store)).toEqual(before);
        input.name = 'Mutated caller copy';
        expect(prepared.candidate.document.name).toBe('Prepared');

        const v2 = { ...minimalDoc('Legacy'), version: 2 };
        const migrated = prepareNativeDocument(v2);
        expect(migrated.ok).toBe(true);
        if (migrated.ok) {
            expect(migrated.candidate.migratedFrom).toBe(2);
            expect(migrated.candidate.document.version).toBe(NUKE_CAD_SCHEMA_VERSION);
        }
    });

    it('rejects malformed native files with structured issues while keeping valid broken-feature documents openable', () => {
        expect(prepareNativeDocument({ ...minimalDoc(), version: 999 }).ok).toBe(false);
        const future = prepareNativeDocument({ ...minimalDoc(), version: 999 });
        expect(future.ok).toBe(false);
        if (!future.ok) {
            expect(future.issues.some((issue) => issue.path === 'version')).toBe(true);
            expect(future.error).toContain('version');
        }

        const duplicate = prepareNativeDocument(
            minimalDoc('Duplicate', {
                bodies: [
                    { id: 'body-1', name: 'One' },
                    { id: 'body-1', name: 'Two' }
                ]
            })
        );
        expect(duplicate.ok).toBe(false);
        if (!duplicate.ok) {
            expect(duplicate.issues.some((issue) => issue.path === 'bodies[1].id')).toBe(true);
        }

        expect(prepareNativeDocument(null).ok).toBe(false);
        const badParams = prepareNativeDocument({
            ...minimalDoc(),
            features: [{ ...padFeature('pad1', 's1'), params: null }]
        });
        expect(badParams.ok).toBe(false);
        const badSketch = prepareNativeDocument({
            ...minimalDoc(),
            features: [padFeature('pad1', 'missing-sketch')]
        });
        expect(badSketch.ok).toBe(false);

        const brokenGeometry = prepareNativeDocument(
            minimalDoc('Repairable', {
                sketches: [sketch('s1')],
                features: [padFeature('pad1', 's1')]
            })
        );
        expect(brokenGeometry.ok).toBe(true);
    });

    it('decides same-file no-op and refresh cases without touching the document', () => {
        expect(
            decideSameFileOpen({
                activeUri: 'file:///work/A.nuke-cad',
                targetUri: 'file:///work/B.nuke-cad',
                activeJson: '{}',
                candidateJson: '{}',
                dirty: true
            })
        ).toMatchObject({ action: 'replace', requiresCandidateRefresh: false });
        expect(
            decideSameFileOpen({
                activeUri: 'file:///work/A.nuke-cad',
                targetUri: 'file:///work/A.nuke-cad',
                activeJson: '{"name":"edited"}',
                candidateJson: '{"name":"disk"}',
                dirty: true
            })
        ).toEqual({ action: 'no-op', requiresCandidateRefresh: false, reason: 'dirty-document-preserved' });
        expect(
            decideSameFileOpen({
                activeUri: 'file:///work/A.nuke-cad',
                targetUri: 'file:///work/A.nuke-cad',
                activeJson: '{"name":"same"}',
                candidateJson: '{"name":"same"}',
                dirty: false
            })
        ).toEqual({ action: 'no-op', requiresCandidateRefresh: false, reason: 'content-identical' });
        expect(
            decideSameFileOpen({
                activeUri: 'file:///work/A.nuke-cad',
                targetUri: 'file:///work/A.nuke-cad',
                activeJson: '{"name":"same"}',
                candidateJson: '{"name":"new"}',
                dirty: false
            })
        ).toEqual({ action: 'refresh', requiresCandidateRefresh: false, reason: 'disk-content-differs' });
        expect(
            decideSameFileOpen({
                activeUri: 'file:///work/A.nuke-cad',
                targetUri: 'file:///work/A.nuke-cad',
                activeJson: '{"name":"same"}',
                candidateJson: '{"name":"same"}',
                dirty: false,
                savedBeforeOpen: true
            })
        ).toEqual({ action: 'no-op', requiresCandidateRefresh: false, reason: 'saved-same-file-matches' });
        expect(
            decideSameFileOpen({
                activeUri: 'file:///work/A.nuke-cad',
                targetUri: 'file:///work/A.nuke-cad',
                activeJson: '{"name":"saved"}',
                candidateJson: '{"name":"before-save"}',
                dirty: false,
                savedBeforeOpen: true
            })
        ).toEqual({ action: 'refresh', requiresCandidateRefresh: true, reason: 'candidate-predates-save' });

        const store = makeStore();
        store.setUri('file:///work/A.nuke-cad');
        store.markSaved();
        store.addParameter('width', 1);
        const coordinator = new CadDocumentReplacementCoordinator(store);
        const before = stateSnapshot(store);
        const decision = coordinator.classifySameFileOpen('file:///work/A.nuke-cad', '{"name":"disk"}');
        expect(decision).toEqual({ action: 'no-op', requiresCandidateRefresh: false, reason: 'dirty-document-preserved' });
        expect(stateSnapshot(store)).toEqual(before);
    });

    it('installs a prepared candidate through the coordinator once and emits an accepted event', () => {
        const store = makeStore('A');
        store.setUri('file:///work/A.nuke-cad');
        store.markSaved();
        store.addParameter('a', 1);
        const coordinator = new CadDocumentReplacementCoordinator(store);
        const events: DocumentReplacementEvent[] = [];
        coordinator.onEvent((event) => events.push(event));
        const request = coordinator.beginRequest();
        expect(coordinator.claimRequest(request)).toBe(true);
        const prepared = prepareNativeDocument(minimalDoc('B'));
        expect(prepared.ok).toBe(true);
        if (!prepared.ok) {
            throw new Error(prepared.error);
        }
        let changes = 0;
        store.onChange(() => changes++);

        const result = coordinator.commitPreparedDocument(request, prepared.candidate, { uri: 'file:///work/B.nuke-cad' });

        expect(result).toEqual({ ok: true });
        expect(changes).toBe(1);
        expect(store.document?.name).toBe('B');
        expect(store.uri).toBe('file:///work/B.nuke-cad');
        expect(store.dirty).toBe(false);
        expect(store.canUndo).toBe(false);
        expect(store.canRedo).toBe(false);
        expect(coordinator.activeRequestId).toBeUndefined();
        expect(events).toEqual([
            {
                type: 'accepted',
                requestId: request.requestId,
                sourceEpoch: request.sourceEpoch,
                sourceRevision: request.sourceRevision,
                sourceUri: request.sourceUri,
                targetUri: 'file:///work/B.nuke-cad',
                outcome: 'replace'
            }
        ]);
    });

    it('discards stale and rejected coordinator commits without changing the active document', () => {
        const store = makeStore('A');
        store.setUri('file:///work/A.nuke-cad');
        store.markSaved();
        store.addParameter('width', 1);
        store.selectBody('body-1');
        const coordinator = new CadDocumentReplacementCoordinator(store);
        const events: DocumentReplacementEvent[] = [];
        coordinator.onEvent((event) => events.push(event));
        const prepared = prepareNativeDocument(minimalDoc('B'));
        expect(prepared.ok).toBe(true);
        if (!prepared.ok) {
            throw new Error(prepared.error);
        }

        const staleRequest = coordinator.beginRequest();
        expect(coordinator.claimRequest(staleRequest)).toBe(true);
        expect(store.setParameter('width', 2).success).toBe(true);
        const beforeStale = stateSnapshot(store);
        const stale = coordinator.commitPreparedDocument(staleRequest, prepared.candidate, { uri: 'file:///work/B.nuke-cad' });
        expect(stale.ok).toBe(false);
        expect(stale.ok ? undefined : stale.reason).toBe('stale');
        expect(stateSnapshot(store)).toEqual(beforeStale);
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({ type: 'discarded', requestId: staleRequest.requestId, reason: 'stale' });

        const rejectedRequest = coordinator.beginRequest();
        expect(coordinator.claimRequest(rejectedRequest)).toBe(true);
        const invalidCandidate = {
            ...prepared.candidate,
            document: { ...prepared.candidate.document, version: 999 }
        };
        const beforeRejected = stateSnapshot(store);
        const rejected = coordinator.commitPreparedDocument(rejectedRequest, invalidCandidate, { uri: 'file:///work/invalid.nuke-cad' });
        expect(rejected.ok).toBe(false);
        expect(rejected.ok ? undefined : rejected.reason).toBe('rejected');
        expect(rejected.ok ? undefined : (rejected.issues?.length ?? 0)).toBeGreaterThan(0);
        expect(stateSnapshot(store)).toEqual(beforeRejected);
        expect(events).toHaveLength(2);
        expect(events[1]).toMatchObject({ type: 'discarded', requestId: rejectedRequest.requestId, reason: 'invalid-candidate' });

        const superseded = coordinator.beginRequest();
        expect(coordinator.claimRequest(superseded)).toBe(true);
        const winner = coordinator.beginRequest();
        expect(coordinator.claimRequest(winner)).toBe(true);
        const leftover = coordinator.commitPreparedDocument(superseded, prepared.candidate, { uri: 'file:///work/ignored.nuke-cad' });
        expect(leftover.ok).toBe(false);
        expect(leftover.ok ? undefined : leftover.reason).toBe('stale');
        expect(events).toHaveLength(2);
        expect(stateSnapshot(store)).toEqual(beforeRejected);
        expect(coordinator.isCurrent(winner)).toBe(true);
    });
});
