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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NUKE_CAD_SCHEMA_VERSION, type NukeCadDocument, type SketchDef } from '../../common/cad-document';
import { CadDocumentStore } from './cad-document-store';
import { makeRecoveryRecord, recoveryRecordKey, type RecoveryPolicy, type RecoveryRecord } from './recovery-model';
import { RecoveryService, type RecoverySketchSource, type RecoveryStableSketchEvent } from './recovery-service';
import { InMemoryRecoveryStorage } from './recovery-storage';

const BASE_TIME = 1_700_000_000_000;

function minimalDoc(name = 'Bracket', version = NUKE_CAD_SCHEMA_VERSION): NukeCadDocument {
    return {
        version,
        name,
        parameters: {},
        datums: [{ id: 'datum-xy', kind: 'XY', name: 'XY Plane' }],
        bodies: [{ id: 'body-1', name: 'Body 1' }],
        sketches: [],
        features: [],
        curves: []
    };
}

function testSketch(id = 'sketch-1'): SketchDef {
    return {
        id,
        name: 'Sketch 1',
        datumId: 'datum-xy',
        primitives: [
            { id: 'point-1', type: 'point', x: 0, y: 0, construction: false },
            { id: 'point-2', type: 'point', x: 10, y: 0, construction: false },
            { id: 'line-1', type: 'line', p1_id: 'point-1', p2_id: 'point-2', construction: false }
        ],
        constraints: [],
        dimensions: []
    };
}

function makeSketchSource(initial?: SketchDef): {
    source: RecoverySketchSource;
    emit: (sketch: SketchDef, sequence?: number) => void;
    setLive: (sketch: SketchDef | undefined) => void;
    sequence: () => number;
} {
    let stable = initial;
    let sequence = initial !== undefined ? 1 : 0;
    const listeners = new Set<(event: RecoveryStableSketchEvent) => void>();
    return {
        source: {
            getStableSketch: () => stable,
            getStableSketchSequence: () => sequence,
            onStableSketch: (listener) => {
                listeners.add(listener);
                return () => listeners.delete(listener);
            }
        },
        emit: (sketch, nextSequence) => {
            stable = sketch;
            sequence = nextSequence ?? sequence + 1;
            for (const listener of [...listeners]) {
                listener({ sequence, sketch });
            }
        },
        setLive: (sketch) => {
            stable = sketch;
        },
        sequence: () => sequence
    };
}

interface HarnessOptions {
    readonly docName?: string;
    readonly uri?: string;
    readonly enabled?: boolean;
    readonly writerId?: string;
    readonly workspaceId?: string;
    readonly workspaceLabel?: string;
    readonly storage?: InMemoryRecoveryStorage;
    readonly clock?: () => number;
    readonly policy?: Partial<RecoveryPolicy>;
    readonly idPrefix?: string;
    readonly writerLabels?: Readonly<Record<string, string>>;
    readonly sourceVersionProvider?: (sourceUri: string) => string | undefined;
}

function createHarness(options: HarnessOptions = {}): {
    store: CadDocumentStore;
    storage: InMemoryRecoveryStorage;
    service: RecoveryService;
} {
    const store = new CadDocumentStore();
    const created = store.loadDocument(minimalDoc(options.docName ?? 'Bracket'));
    expect(created.success).toBe(true);
    if (options.uri !== undefined) {
        store.setUri(options.uri);
    }
    const storage = options.storage ?? new InMemoryRecoveryStorage();
    let counter = 0;
    const service = new RecoveryService({
        store,
        storage,
        workspace: { id: options.workspaceId ?? 'file:///work/alpha', label: options.workspaceLabel ?? 'Alpha' },
        enabled: options.enabled ?? true,
        writerId: options.writerId ?? 'writer-a',
        createId: () => `${options.idPrefix ?? 'draft'}-${++counter}`,
        clock: options.clock,
        policy: options.policy,
        writerLabels: options.writerLabels,
        sourceVersionProvider: options.sourceVersionProvider
    });
    return { store, storage, service };
}

async function seedStoredRecord(storage: InMemoryRecoveryStorage, record: RecoveryRecord): Promise<void> {
    const result = await storage.put(record.workspaceId, recoveryRecordKey(record), record);
    expect(result.ok).toBe(true);
}

function recordFor(
    overrides: Partial<RecoveryRecord> = {},
    doc: NukeCadDocument = minimalDoc('Seeded'),
    workspaceId = 'file:///work/alpha',
    writerId = 'writer-seeded'
): RecoveryRecord {
    const documentJson = overrides.documentJson ?? JSON.stringify(doc, null, 2);
    return makeRecoveryRecord({
        workspaceId,
        draftId: overrides.draftId ?? 'seeded-draft',
        writerId,
        displayName: doc.name,
        createdAt: BASE_TIME - 10_000,
        updatedAt: BASE_TIME - 5_000,
        sequence: 1,
        documentEpoch: 1,
        revision: 1,
        dirty: true,
        stableSketchSequence: 0,
        documentVersion: overrides.documentVersion ?? NUKE_CAD_SCHEMA_VERSION,
        documentJson,
        ...overrides
    });
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
    let resolve!: () => void;
    const promise = new Promise<void>((res) => {
        resolve = res;
    });
    return { promise, resolve };
}

async function waitFor(predicate: () => boolean, attempts = 200): Promise<void> {
    for (let i = 0; i < attempts; i += 1) {
        if (predicate()) {
            return;
        }
        await Promise.resolve();
    }
    throw new Error('Timed out waiting for condition');
}

describe('RecoveryService', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(BASE_TIME));
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('debounces burst edits, deduplicates equivalent state, and ignores selection/build noise', async () => {
        const { store, storage, service } = createHarness({ uri: 'file:///work/alpha/Bracket.nuke-cad' });
        await service.start();
        store.setParameter('width', 10);
        await vi.advanceTimersByTimeAsync(300);
        store.setParameter('width', 20);
        await vi.advanceTimersByTimeAsync(999);
        expect((await storage.list('file:///work/alpha')).entries).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(1);
        await service.whenIdle();
        let listed = await service.listDrafts();
        expect(listed.drafts).toHaveLength(1);
        const first = listed.drafts[0];
        expect(service.getLatestRecoverableDraft()?.draftId).toBe(first.draftId);
        expect(first.draftId).not.toBe(String(store.documentEpoch));
        expect(first.writerId).toBe('writer-a');
        expect(first.origin).toBe('saved');
        expect(first.revision).toBe(store.revision);
        expect(first.sequence).toBe(1);
        expect(first.updatedAt).toBe(BASE_TIME + 1_300);
        const stored = await storage.list('file:///work/alpha');
        expect(stored.entries).toHaveLength(1);
        const decodedDoc = JSON.parse((stored.entries[0].value as RecoveryRecord).documentJson) as NukeCadDocument;
        expect(decodedDoc.parameters.width).toBe(20);

        // Selection, feature-result and projected-primitive churn is not an edit.
        const writesBefore = stored.entries.length;
        store.clearSelection();
        store.setFeatureResults([]);
        store.setProjectedPrimitives({});
        await vi.advanceTimersByTimeAsync(3_000);
        await service.whenIdle();
        listed = await service.listDrafts();
        expect(listed.drafts).toHaveLength(1);
        expect(listed.drafts[0].sequence).toBe(1);
        expect(listed.drafts[0].updatedAt).toBe(first.updatedAt);
        expect((await storage.list('file:///work/alpha')).entries).toHaveLength(writesBefore);

        store.setParameter('width', 30);
        await vi.advanceTimersByTimeAsync(1_000);
        await service.whenIdle();
        listed = await service.listDrafts();
        expect(listed.drafts).toHaveLength(1);
        expect(listed.drafts[0].draftId).toBe(first.draftId);
        expect(listed.drafts[0].writerId).toBe('writer-a');
        expect(listed.drafts[0].sequence).toBe(2);
        expect(listed.drafts[0].updatedAt).toBeGreaterThan(first.updatedAt);
        const updatedDoc = JSON.parse(
            ((await storage.list('file:///work/alpha')).entries[0].value as RecoveryRecord).documentJson
        ) as NukeCadDocument;
        expect(updatedDoc.parameters.width).toBe(30);
        await service.dispose();
    });

    it('writes at least once during a continuous edit stream via the maximum dirty interval', async () => {
        const { store, storage, service } = createHarness({ policy: { idleDelayMs: 1_000, maxDirtyIntervalMs: 5_000 } });
        await service.start();
        const putSpy = vi.spyOn(storage, 'put');
        for (let i = 1; i <= 15; i += 1) {
            store.setParameter('width', i);
            await vi.advanceTimersByTimeAsync(400);
            if (i === 13) {
                // At 5.2 s the max-interval timer has fired even though edits never paused for 1 s.
                await service.whenIdle();
                expect(putSpy).toHaveBeenCalled();
            }
        }
        await vi.advanceTimersByTimeAsync(1_000);
        await service.whenIdle();
        expect(putSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
        const listed = await service.listDrafts();
        expect(listed.drafts).toHaveLength(1);
        expect(listed.drafts[0].sequence).toBeGreaterThanOrEqual(2);
        const stored = await storage.list('file:///work/alpha');
        expect(stored.entries).toHaveLength(1);
        const finalRecord = stored.entries[0].value as RecoveryRecord;
        const finalDoc = JSON.parse(finalRecord.documentJson) as NukeCadDocument;
        expect(finalDoc.parameters.width).toBe(15);
        expect(finalRecord.revision).toBe(store.revision);
        await service.dispose();
    });

    it('captures clean documents with a dirty stable sketch, preserves them across save, and clears after finish+save', async () => {
        const { store, storage, service } = createHarness({ uri: 'file:///work/alpha/Bracket.nuke-cad' });
        await service.start();
        const sketch = makeSketchSource();
        const unregister = service.registerSketchSource({
            mode: 'new',
            sketchId: 'sketch-1',
            datumId: 'datum-xy',
            baselineRevision: store.revision,
            baselineSequence: 0,
            source: sketch.source
        });
        expect(store.dirty).toBe(false);
        sketch.emit(testSketch());
        await vi.advanceTimersByTimeAsync(1_000);
        await service.whenIdle();
        let listed = await service.listDrafts();
        expect(listed.drafts).toHaveLength(1);
        let descriptor = listed.drafts[0];
        expect(descriptor.dirty).toBe(false);
        expect(descriptor.hasUnfinishedSketch).toBe(true);
        expect(descriptor.sketchMode).toBe('new');
        expect(descriptor.sketchId).toBe('sketch-1');
        expect(descriptor.updatedAt).toBe(BASE_TIME + 1_000);
        let storedRecord = (await storage.list('file:///work/alpha')).entries[0].value as RecoveryRecord;
        expect(storedRecord.dirty).toBe(false);
        expect(storedRecord.sketch?.mode).toBe('new');
        expect(storedRecord.sketch?.baselineSequence).toBe(0);
        expect(storedRecord.stableSketchSequence).toBe(1);

        // Saving the clean committed document while the sketch is unfinished keeps the draft.
        const cleanSnapshot = store.captureDocumentSnapshot()!;
        expect(store.commitSavedSnapshot(cleanSnapshot, 'file:///work/alpha/Bracket.nuke-cad').success).toBe(true);
        await service.whenIdle();
        listed = await service.listDrafts();
        expect(listed.drafts).toHaveLength(1);
        expect(listed.drafts[0].hasUnfinishedSketch).toBe(true);

        // A second stable sketch snapshot updates the same draft and sequence.
        const editedSketch = testSketch();
        editedSketch.primitives[1] = { id: 'point-2', type: 'point', x: 20, y: 0, construction: false };
        sketch.emit(editedSketch, 2);
        await service.flush();
        storedRecord = (await storage.list('file:///work/alpha')).entries[0].value as RecoveryRecord;
        expect(storedRecord.stableSketchSequence).toBe(2);
        expect(storedRecord.sketch?.sketch.primitives[1]).toMatchObject({ x: 20 });
        expect(storedRecord.sequence ?? 0).toBeGreaterThan(1);

        // Finish the sketch into the document (dirty document) and capture it.
        unregister();
        expect(store.upsertSketch(editedSketch).success).toBe(true);
        await vi.advanceTimersByTimeAsync(1_000);
        await service.whenIdle();
        listed = await service.listDrafts();
        expect(listed.drafts).toHaveLength(1);
        descriptor = listed.drafts[0];
        expect(descriptor.dirty).toBe(true);
        expect(descriptor.hasUnfinishedSketch).toBe(false);
        expect(descriptor.sequence).toBeGreaterThan(1);
        storedRecord = (await storage.list('file:///work/alpha')).entries[0].value as RecoveryRecord;
        expect(storedRecord.sketch).toBeUndefined();

        // Save matching revision clears the draft; restore/discard preserves until explicit action.
        const snapshot = store.captureDocumentSnapshot()!;
        expect(store.commitSavedSnapshot(snapshot, 'file:///work/alpha/Bracket.nuke-cad').success).toBe(true);
        await service.whenIdle();
        listed = await service.listDrafts();
        expect(listed.drafts).toHaveLength(0);
        expect((await storage.list('file:///work/alpha')).entries).toHaveLength(0);
        await service.dispose();
    });

    it('keeps the completed stable sketch snapshot when a new gesture starts before the debounced write', async () => {
        const { store, storage, service } = createHarness({ uri: 'file:///work/alpha/Bracket.nuke-cad' });
        await service.start();
        const sketch = makeSketchSource();
        const unregister = service.registerSketchSource({
            mode: 'new',
            sketchId: 'sketch-1',
            datumId: 'datum-xy',
            baselineRevision: store.revision,
            baselineSequence: 0,
            source: sketch.source
        });
        sketch.emit(testSketch(), 1);
        // Simulate the live sketch entering a new in-progress gesture: the live
        // getter becomes undefined, but the completed checkpoint must survive.
        sketch.setLive(undefined);
        await vi.advanceTimersByTimeAsync(1_000);
        await service.whenIdle();

        const listed = await service.listDrafts();
        expect(listed.drafts).toHaveLength(1);
        expect(listed.drafts[0].hasUnfinishedSketch).toBe(true);
        const storedRecord = (await storage.list('file:///work/alpha')).entries[0].value as RecoveryRecord;
        expect(storedRecord.stableSketchSequence).toBe(1);
        expect(storedRecord.sketch?.sketch.primitives).toHaveLength(3);
        expect(storedRecord.sketch?.sketch.id).toBe('sketch-1');
        unregister();
        await service.dispose();
    });

    it('clears only matching saved revisions and preserves newer edits or unfinished sketches', async () => {
        const first = createHarness({ uri: 'file:///work/alpha/Bracket.nuke-cad', writerId: 'writer-a' });
        await first.service.start();
        first.store.setParameter('width', 10);
        await first.service.flush();
        let listed = await first.service.listDrafts();
        expect(listed.drafts).toHaveLength(1);
        expect(listed.drafts[0].revision).toBe(first.store.revision);
        const savedSnapshot = first.store.captureDocumentSnapshot()!;
        expect(first.store.commitSavedSnapshot(savedSnapshot, 'file:///work/alpha/Bracket.nuke-cad').success).toBe(true);
        await first.service.whenIdle();
        expect((await first.service.listDrafts()).drafts).toHaveLength(0);

        // Stale save after a newer edit does not delete the newer recovery record.
        first.store.setParameter('width', 11);
        await first.service.flush();
        const staleSnapshot = first.store.captureDocumentSnapshot()!;
        first.store.setParameter('width', 12);
        expect(first.store.commitSavedSnapshot(staleSnapshot, 'file:///work/alpha/Bracket.nuke-cad')).toMatchObject({
            success: false,
            reason: 'stale'
        });
        await first.service.whenIdle();
        listed = await first.service.listDrafts();
        expect(listed.drafts).toHaveLength(1);
        expect(listed.drafts[0].revision).toBe(staleSnapshot.revision);
        await first.service.flush();
        const latest = await first.service.listDrafts();
        expect(latest.drafts[0].revision).toBe(first.store.revision);
        await first.service.dispose();

        // A dirty sketch envelope survives a save boundary that happens before the sketch is finished.
        const second = createHarness({ uri: 'file:///work/alpha/Bracket.nuke-cad', writerId: 'writer-b' });
        await second.service.start();
        second.store.setParameter('width', 10);
        const sketch = makeSketchSource();
        second.service.registerSketchSource({
            mode: 'edit',
            sketchId: 'sketch-1',
            datumId: 'datum-xy',
            baselineRevision: second.store.revision,
            source: sketch.source
        });
        sketch.emit(testSketch());
        await second.service.flush();
        listed = await second.service.listDrafts();
        expect(listed.drafts[0].hasUnfinishedSketch).toBe(true);
        const dirtySketchSave = second.store.captureDocumentSnapshot()!;
        expect(second.store.commitSavedSnapshot(dirtySketchSave, 'file:///work/alpha/Bracket.nuke-cad').success).toBe(true);
        await vi.advanceTimersByTimeAsync(1_000);
        await second.service.whenIdle();
        listed = await second.service.listDrafts();
        expect(listed.drafts).toHaveLength(1);
        expect(listed.drafts[0].hasUnfinishedSketch).toBe(true);
        expect(listed.drafts[0].dirty).toBe(false);
        await second.service.dispose();
    });

    it('clears matching drafts on accepted close/replacement but preserves unfinished sketch envelopes', async () => {
        const closeHarness = createHarness({ writerId: 'writer-close' });
        await closeHarness.service.start();
        closeHarness.store.setParameter('width', 10);
        await closeHarness.service.flush();
        expect((await closeHarness.service.listDrafts()).drafts).toHaveLength(1);
        closeHarness.store.closeDocument();
        await closeHarness.service.whenIdle();
        expect((await closeHarness.service.listDrafts()).drafts).toHaveLength(0);
        await closeHarness.service.dispose();

        const replaceHarness = createHarness({ writerId: 'writer-replace' });
        await replaceHarness.service.start();
        replaceHarness.store.setParameter('width', 10);
        await replaceHarness.service.flush();
        const beforeReplace = await replaceHarness.service.listDrafts();
        expect(beforeReplace.drafts).toHaveLength(1);
        const replacement = replaceHarness.store.replaceDocument(minimalDoc('Replacement'), {
            dirty: true,
            uri: 'file:///work/alpha/Replacement.nuke-cad'
        });
        expect(replacement.success).toBe(true);
        await replaceHarness.service.whenIdle();
        await vi.advanceTimersByTimeAsync(1_000);
        await replaceHarness.service.whenIdle();
        const afterReplace = await replaceHarness.service.listDrafts();
        expect(afterReplace.drafts).toHaveLength(1);
        expect(afterReplace.drafts[0].displayName).toBe('Replacement');
        expect(afterReplace.drafts[0].draftId).not.toBe(beforeReplace.drafts[0].draftId);
        await replaceHarness.service.dispose();

        const preserved = createHarness({ writerId: 'writer-preserve' });
        await preserved.service.start();
        const sketch = makeSketchSource();
        preserved.service.registerSketchSource({
            mode: 'new',
            sketchId: 'sketch-1',
            datumId: 'datum-xy',
            baselineRevision: preserved.store.revision,
            source: sketch.source
        });
        sketch.emit(testSketch());
        await preserved.service.flush();
        preserved.store.closeDocument();
        await preserved.service.whenIdle();
        const listed = await preserved.service.listDrafts();
        expect(listed.drafts).toHaveLength(1);
        expect(listed.drafts[0].hasUnfinishedSketch).toBe(true);
        await preserved.service.dispose();
    });

    it('handles delayed writes after deletion and discard during an in-flight write', async () => {
        const { store, storage, service } = createHarness({ writerId: 'writer-delay' });
        await service.start();
        store.setParameter('width', 10);
        await service.flush();
        const oldDescriptor = (await service.listDrafts()).drafts[0];
        expect(oldDescriptor).toBeDefined();

        const gate = deferred();
        let writeStarted = false;
        storage.memoryBackend.setWriteDelay(async () => {
            writeStarted = true;
            await gate.promise;
        });
        store.setParameter('width', 11);
        await vi.advanceTimersByTimeAsync(1_000);
        await waitFor(() => writeStarted);
        // Explicit discard runs while the update write is still delayed.
        const discarded = await service.discardDraft(
            {
                draftId: oldDescriptor.draftId,
                writerId: oldDescriptor.writerId,
                sequence: oldDescriptor.sequence,
                updatedAt: oldDescriptor.updatedAt
            },
            { expected: oldDescriptor.token }
        );
        expect(discarded.ok).toBe(true);
        gate.resolve();
        await service.whenIdle();
        expect((await service.listDrafts()).drafts).toHaveLength(0);
        expect((await storage.list('file:///work/alpha')).entries).toHaveLength(0);

        // Clear workspace during another delayed write also prevents resurrection.
        storage.memoryBackend.setWriteDelay(undefined);
        store.setParameter('width', 12);
        await service.flush();
        expect((await storage.list('file:///work/alpha')).entries).toHaveLength(1);
        const gate2 = deferred();
        let started2 = false;
        storage.memoryBackend.setWriteDelay(async () => {
            started2 = true;
            await gate2.promise;
        });
        store.setParameter('width', 13);
        await vi.advanceTimersByTimeAsync(1_000);
        await waitFor(() => started2);
        const cleared = await service.clearWorkspaceDrafts();
        expect(cleared.ok).toBe(true);
        gate2.resolve();
        await service.whenIdle();
        expect((await service.listDrafts()).drafts).toHaveLength(0);
        expect((await storage.list('file:///work/alpha')).entries).toHaveLength(0);
        await service.dispose();
    });

    it('protects stale list actions and creates a fresh draft after explicit discard and new edits', async () => {
        const { store, service } = createHarness({ writerId: 'writer-stale' });
        await service.start();
        store.setParameter('width', 10);
        await service.flush();
        const first = (await service.listDrafts()).drafts[0];
        store.setParameter('width', 11);
        await service.flush();
        const second = (await service.listDrafts()).drafts[0];
        expect(second.sequence).toBe(first.sequence + 1);

        const staleDiscard = await service.discardDraft({ draftId: first.draftId }, { expected: first.token });
        expect(staleDiscard.ok).toBe(false);
        if (!staleDiscard.ok) {
            expect(staleDiscard.reason).toBe('stale');
            expect(staleDiscard.current?.sequence).toBe(second.sequence);
        }
        expect((await service.listDrafts()).drafts).toHaveLength(1);

        const staleRestore = await service.restoreDraft({ draftId: first.draftId }, { expected: first.token });
        expect(staleRestore.ok).toBe(false);
        if (!staleRestore.ok) {
            expect(staleRestore.reason).toBe('stale');
        }
        expect((await service.listDrafts()).drafts).toHaveLength(1);

        const discarded = await service.discardDraft({ draftId: second.draftId, writerId: second.writerId }, { expected: second.token });
        expect(discarded).toMatchObject({ ok: true, deleted: 1 });
        expect((await service.listDrafts()).drafts).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(3_000);
        expect((await service.listDrafts()).drafts).toHaveLength(0);

        store.setParameter('width', 12);
        await service.flush();
        const fresh = (await service.listDrafts()).drafts[0];
        expect(fresh.draftId).not.toBe(first.draftId);
        expect(fresh.sequence).toBe(1);
        await service.dispose();
    });

    it('keeps a newer checkpoint written between draft validation and conditional deletion', async () => {
        const { storage, service } = createHarness();
        await service.start();
        const original = recordFor({ draftId: 'race-draft', writerId: 'writer-race', sequence: 1, updatedAt: BASE_TIME - 5_000 });
        await seedStoredRecord(storage, original);
        const listed = await service.listDrafts();
        const descriptor = listed.drafts[0];
        expect(descriptor).toBeDefined();
        const key = recoveryRecordKey(original);
        const newerDocument = minimalDoc('Seeded');
        newerDocument.parameters.width = 99;
        const newer: RecoveryRecord = {
            ...original,
            sequence: 2,
            updatedAt: original.updatedAt + 1_000,
            revision: original.revision + 1,
            documentJson: JSON.stringify(newerDocument, null, 2)
        };
        const originalDeleteIf = storage.deleteIf.bind(storage);
        const deleteIfSpy = vi.spyOn(storage, 'deleteIf').mockImplementationOnce(async (workspaceId, entryKey, matches) => {
            // Another window commits a newer checkpoint after this window listed
            // and validated the old token, before the conditional delete runs.
            storage.memoryBackend.seedRaw(workspaceId, entryKey, newer);
            return originalDeleteIf(workspaceId, entryKey, matches);
        });

        const discarded = await service.discardDraft(
            { draftId: descriptor.draftId, writerId: descriptor.writerId },
            { expected: descriptor.token }
        );

        expect(deleteIfSpy).toHaveBeenCalledTimes(1);
        expect(discarded).toMatchObject({ ok: false, reason: 'stale' });
        if (!discarded.ok) {
            expect(discarded.current?.sequence).toBe(2);
        }
        const retained = (await storage.list('file:///work/alpha')).entries.find((entry) => entry.key === key);
        expect(retained).toBeDefined();
        expect((retained?.value as RecoveryRecord).sequence).toBe(2);
        expect(JSON.parse((retained?.value as RecoveryRecord).documentJson).parameters.width).toBe(99);
        await service.dispose();
    });

    it('restores validated/migrated fresh dirty copies with hints and warnings, preserves drafts on all failures, and keeps corrupted entries for cleanup', async () => {
        const { store, service } = createHarness({
            uri: 'file:///work/alpha/Bracket.nuke-cad',
            writerId: 'writer-restore',
            sourceVersionProvider: (uri) => (uri === 'file:///work/alpha/Bracket.nuke-cad' ? 'source-v2' : undefined)
        });
        await service.start();
        store.setParameter('width', 10);
        const sketch = makeSketchSource();
        service.registerSketchSource({
            mode: 'edit',
            sketchId: 'sketch-1',
            datumId: 'datum-xy',
            baselineRevision: store.revision,
            baselineSequence: 0,
            source: sketch.source
        });
        sketch.emit(testSketch());
        await service.flush();
        const descriptor = (await service.listDrafts()).drafts[0];
        const restored = await service.restoreDraft(
            {
                draftId: descriptor.draftId,
                writerId: descriptor.writerId,
                sequence: descriptor.sequence,
                updatedAt: descriptor.updatedAt
            },
            { expected: descriptor.token, currentSourceVersion: 'source-v2' }
        );
        expect(restored.ok).toBe(true);
        if (restored.ok) {
            expect(restored.dirty).toBe(true);
            expect(restored.requiresExplicitDestination).toBe(true);
            expect(restored.document.name).toBe('Bracket');
            expect(restored.document.parameters.width).toBe(10);
            expect(restored.sourceUri).toBe('file:///work/alpha/Bracket.nuke-cad');
            expect(restored.sourceChanged).toBe(false);
            expect(restored.suggestedCopyName).toBe('Bracket recovered.nuke-cad');
            expect(restored.sketchHint?.sketchId).toBe('sketch-1');
            expect(restored.sketchHint?.mode).toBe('edit');
            expect(restored.sketchHint?.sketch.primitives).toHaveLength(3);
            expect(restored.warnings.some((warning) => warning.includes('relative CAD asset'))).toBe(false);
        }
        // Restore never deletes the draft.
        expect((await service.listDrafts()).drafts).toHaveLength(1);
        await service.dispose();

        // Legacy document migration, corrupted/unsupported entries, and explicit cleanup.
        const legacyStorage = new InMemoryRecoveryStorage();
        const legacyDoc = minimalDoc('Legacy', 2);
        const legacyRecord = recordFor(
            {
                draftId: 'legacy',
                writerId: 'writer-legacy',
                documentJson: JSON.stringify(legacyDoc, null, 2),
                documentVersion: 2,
                updatedAt: BASE_TIME
            },
            legacyDoc
        );
        await seedStoredRecord(legacyStorage, legacyRecord);
        const badVersionKey = recoveryRecordKey({ workspaceId: 'file:///work/alpha', draftId: 'future', writerId: 'writer-future' });
        await legacyStorage.put('file:///work/alpha', badVersionKey, {
            ...legacyRecord,
            version: 9,
            draftId: 'future',
            writerId: 'writer-future'
        });
        const badDocumentKey = recoveryRecordKey({ workspaceId: 'file:///work/alpha', draftId: 'broken', writerId: 'writer-broken' });
        await legacyStorage.put('file:///work/alpha', badDocumentKey, {
            ...legacyRecord,
            draftId: 'broken',
            writerId: 'writer-broken',
            documentJson: '{"version":3}',
            documentVersion: 3
        });
        const legacy = createHarness({ storage: legacyStorage, writerId: 'writer-legacy' });
        await legacy.service.start();
        const listed = await legacy.service.listDrafts();
        expect(listed.ok).toBe(true);
        expect(listed.drafts).toHaveLength(1);
        expect(listed.invalid.map((entry) => entry.reason).sort()).toEqual(['invalid-document', 'unsupported-version']);
        expect((await legacyStorage.list('file:///work/alpha')).entries).toHaveLength(3);

        const migrated = await legacy.service.restoreDraft({ draftId: 'legacy', writerId: 'writer-legacy' });
        expect(migrated.ok).toBe(true);
        if (migrated.ok) {
            expect(migrated.migratedFrom).toBe(2);
            expect(migrated.document.version).toBe(NUKE_CAD_SCHEMA_VERSION);
            expect(migrated.document.name).toBe('Legacy');
        }
        const unsupportedRestore = await legacy.service.restoreDraft({ draftId: 'future', writerId: 'writer-future' });
        expect(unsupportedRestore.ok).toBe(false);
        if (!unsupportedRestore.ok) {
            expect(unsupportedRestore.reason).toBe('unsupported-version');
        }
        const invalidRestore = await legacy.service.restoreDraft({ draftId: 'broken', writerId: 'writer-broken' });
        expect(invalidRestore.ok).toBe(false);
        if (!invalidRestore.ok) {
            expect(invalidRestore.reason).toBe('invalid');
        }
        expect((await legacyStorage.list('file:///work/alpha')).entries).toHaveLength(3);
        const cleared = await legacy.service.clearWorkspaceDrafts();
        expect(cleared).toMatchObject({ ok: true, deleted: 3 });
        expect((await legacyStorage.list('file:///work/alpha')).entries).toHaveLength(0);
        await legacy.service.dispose();
    });

    it('reports source changes in descriptors and restore results', async () => {
        const storage = new InMemoryRecoveryStorage();
        const doc = minimalDoc('Imported');
        const record = recordFor(
            {
                draftId: 'imported',
                writerId: 'writer-source',
                sourceUri: 'file:///work/alpha/Imported.nuke-cad',
                sourceVersion: 'source-v1',
                updatedAt: BASE_TIME
            },
            doc
        );
        await seedStoredRecord(storage, record);
        const harness = createHarness({
            storage,
            writerId: 'writer-viewer',
            sourceVersionProvider: () => 'source-v2'
        });
        await harness.service.start();
        const listed = await harness.service.listDrafts();
        expect(listed.drafts).toHaveLength(1);
        expect(listed.drafts[0].sourceStatus).toBe('changed');
        expect(listed.drafts[0].sourceWarning).toContain('source file changed');
        const restored = await harness.service.restoreDraft({ draftId: 'imported', writerId: 'writer-source' });
        expect(restored.ok).toBe(true);
        if (restored.ok) {
            expect(restored.sourceStatus).toBe('changed');
            expect(restored.sourceWarning).toContain('source file changed');
        }
        await harness.service.dispose();
    });

    it('handles two writer windows with labelled copies and isolates saves per writer', async () => {
        const storage = new InMemoryRecoveryStorage();
        const first = createHarness({
            storage,
            writerId: 'writer-aaaaaa',
            writerLabels: { 'writer-aaaaaa': 'Window A', 'writer-bbbbbb': 'Window B' }
        });
        const second = createHarness({
            storage,
            writerId: 'writer-bbbbbb',
            writerLabels: { 'writer-aaaaaa': 'Window A', 'writer-bbbbbb': 'Window B' }
        });
        await first.service.start();
        await second.service.start();
        first.store.setParameter('width', 10);
        second.store.setParameter('width', 20);
        await first.service.flush();
        await second.service.flush();
        const listed = await first.service.listDrafts();
        expect(listed.drafts).toHaveLength(2);
        expect(listed.drafts.map((draft) => draft.draftName).sort()).toEqual(['Bracket (Window A)', 'Bracket (Window B)']);
        expect(listed.drafts.map((draft) => draft.suggestedCopyName).sort()).toEqual(
            ['Bracket recovered (Window A).nuke-cad', 'Bracket recovered (Window B).nuke-cad'].sort()
        );

        // Saving writer A's matching revision removes only A's copy.
        const snapshot = first.store.captureDocumentSnapshot()!;
        expect(first.store.commitSavedSnapshot(snapshot, 'file:///work/alpha/Bracket.nuke-cad').success).toBe(true);
        await first.service.whenIdle();
        const afterSave = await second.service.listDrafts();
        expect(afterSave.drafts).toHaveLength(1);
        expect(afterSave.drafts[0].writerId).toBe('writer-bbbbbb');
        await first.service.dispose();
        await second.service.dispose();
    });

    it('partitions identical filenames and identities by workspace and handles time skew', async () => {
        const storage = new InMemoryRecoveryStorage();
        const workspaceA = createHarness({ storage, workspaceId: 'file:///work/alpha', writerId: 'same-writer', idPrefix: 'same-draft' });
        const workspaceB = createHarness({ storage, workspaceId: 'file:///work/beta', writerId: 'same-writer', idPrefix: 'same-draft' });
        await workspaceA.service.start();
        await workspaceB.service.start();
        workspaceA.store.setParameter('width', 10);
        workspaceB.store.setParameter('width', 20);
        await workspaceA.service.flush();
        await workspaceB.service.flush();
        expect((await workspaceA.service.listDrafts()).drafts).toHaveLength(1);
        expect((await workspaceB.service.listDrafts()).drafts).toHaveLength(1);
        const keyA = (await workspaceA.service.listDrafts()).drafts[0].key;
        const keyB = (await workspaceB.service.listDrafts()).drafts[0].key;
        expect(keyA).not.toBe(keyB);
        expect(workspaceA.service.getStatus().workspaceId).toBe('file:///work/alpha');
        expect(workspaceB.service.getStatus().workspaceId).toBe('file:///work/beta');
        await workspaceA.service.clearWorkspaceDrafts();
        expect((await workspaceA.service.listDrafts()).drafts).toHaveLength(0);
        expect((await workspaceB.service.listDrafts()).drafts).toHaveLength(1);
        await workspaceA.service.dispose();
        await workspaceB.service.dispose();

        // Clock skew: a future writer timestamp sorts first and is not treated as expired.
        const skewStorage = new InMemoryRecoveryStorage();
        let timeA = BASE_TIME;
        let timeB = BASE_TIME + 10 * 24 * 60 * 60 * 1_000;
        const skewA = createHarness({ storage: skewStorage, writerId: 'writer-skew-a', clock: () => timeA });
        const skewB = createHarness({ storage: skewStorage, writerId: 'writer-skew-b', clock: () => timeB });
        await skewA.service.start();
        await skewB.service.start();
        skewA.store.setParameter('width', 1);
        skewB.store.setParameter('width', 2);
        await skewA.service.flush();
        await skewB.service.flush();
        const skewList = await skewA.service.listDrafts({ now: timeA });
        expect(skewList.drafts.map((draft) => draft.writerId)).toEqual(['writer-skew-b', 'writer-skew-a']);
        expect(skewList.drafts.every((draft) => !draft.expired)).toBe(true);
        expect(timeB).toBeGreaterThan(timeA);
        await skewA.service.dispose();
        await skewB.service.dispose();
    });

    it('supports preference opt-in off/on and explicit purge decisions without silent deletion', async () => {
        const { store, service } = createHarness({ enabled: false });
        await service.start();
        expect(service.enabled).toBe(false);
        store.setParameter('width', 10);
        await vi.advanceTimersByTimeAsync(2_000);
        await service.whenIdle();
        expect((await service.listDrafts()).drafts).toHaveLength(0);

        const enabled = await service.setEnabled(true);
        expect(enabled.enabled).toBe(true);
        store.setParameter('width', 11);
        await service.flush();
        expect((await service.listDrafts()).drafts).toHaveLength(1);

        const disabled = await service.setEnabled(false);
        expect(disabled.enabled).toBe(false);
        expect(disabled.storedDraftCount).toBe(1);
        expect(disabled.purged).toBe(0);
        expect(disabled.requiresPurgeDecision).toBe(true);
        expect(service.getStatus().requiresPurgeDecision).toBe(true);
        expect((await service.listDrafts()).drafts).toHaveLength(1);
        store.setParameter('width', 12);
        await vi.advanceTimersByTimeAsync(2_000);
        await service.whenIdle();
        expect((await service.listDrafts()).drafts).toHaveLength(1);

        const kept = await service.setEnabled(false, { purgeExisting: false });
        expect(kept.requiresPurgeDecision).toBe(false);
        expect((await service.listDrafts()).drafts).toHaveLength(1);

        const purged = await service.setEnabled(false, { purgeExisting: true });
        expect(purged.purged).toBe(1);
        expect(purged.requiresPurgeDecision).toBe(false);
        expect((await service.listDrafts()).drafts).toHaveLength(0);
        await service.dispose();
    });

    it('surfaces quota/unavailable statuses honestly and keeps the previous draft when a write fails', async () => {
        const { store, storage, service } = createHarness({ writerId: 'writer-status' });
        await service.start();
        store.setParameter('width', 10);
        await service.flush();
        const before = (await service.listDrafts()).drafts[0];
        expect(before).toBeDefined();

        storage.memoryBackend.setQuotaExceeded(true);
        store.setParameter('width', 11);
        await service.flush();
        expect(service.getStatus().storage.status).toBe('quota-exceeded');
        expect(service.getStatus().lastError).toContain('quota');
        const kept = await service.listDrafts();
        expect(kept.drafts).toHaveLength(1);
        expect(kept.drafts[0].sequence).toBe(before.sequence);

        storage.memoryBackend.setQuotaExceeded(false);
        storage.memoryBackend.setUnavailable(true, 'profile storage offline');
        store.setParameter('width', 12);
        await service.flush();
        expect(service.getStatus().storage.available).toBe(false);
        expect(service.getStatus().storage.status).toBe('unavailable');
        const offlineList = await service.listDrafts();
        expect(offlineList.ok).toBe(false);
        expect(offlineList.status).toBe('unavailable');
        expect(storage.memoryBackend.snapshotRaw('file:///work/alpha')).toHaveLength(1);

        storage.memoryBackend.setUnavailable(false);
        const recoveredBefore = await service.listDrafts();
        expect(recoveredBefore.ok).toBe(true);
        expect(recoveredBefore.drafts).toHaveLength(1);
        expect(recoveredBefore.drafts[0].sequence).toBe(before.sequence);
        store.setParameter('width', 13);
        await service.flush();
        const recovered = await service.listDrafts();
        expect(recovered.ok).toBe(true);
        expect(recovered.drafts).toHaveLength(1);
        const decoded = JSON.parse(
            ((await storage.list('file:///work/alpha')).entries[0].value as RecoveryRecord).documentJson
        ) as NukeCadDocument;
        expect(decoded.parameters.width).toBe(13);
        await service.dispose();
    });

    it('rejects records over the per-record byte limit while preserving the existing draft', async () => {
        const storage = new InMemoryRecoveryStorage();
        const { store, service } = createHarness({ storage, policy: { maxRecordBytes: 5_000 }, writerId: 'writer-limit' });
        await service.start();
        store.setParameter('width', 10);
        await service.flush();
        const existing = (await service.listDrafts()).drafts[0];
        expect(existing).toBeDefined();
        // Add a large parameter name so the next candidate exceeds 5,000 bytes.
        expect(store.setParameter('p'.repeat(6_000), 1).success).toBe(true);
        await service.flush();
        expect(service.getStatus().overCapacity).toBe(true);
        expect(service.getStatus().lastError).toContain('per-record limit');
        const listed = await service.listDrafts();
        expect(listed.drafts).toHaveLength(1);
        expect(listed.drafts[0].draftId).toBe(existing.draftId);
        const storedRecord = (await storage.list('file:///work/alpha')).entries[0].value as RecoveryRecord;
        const storedDoc = JSON.parse(storedRecord.documentJson) as NukeCadDocument;
        expect(storedDoc.parameters.width).toBe(10);
        await service.dispose();
    });

    it('enforces the 5-draft workspace limit by evicting the oldest evictable record', async () => {
        const storage = new InMemoryRecoveryStorage();
        for (let i = 0; i < 5; i += 1) {
            await seedStoredRecord(
                storage,
                recordFor(
                    {
                        draftId: `old-${i}`,
                        writerId: `old-writer-${i}`,
                        updatedAt: BASE_TIME - 100_000 + i * 1_000,
                        createdAt: BASE_TIME - 100_000 + i * 1_000
                    },
                    minimalDoc(`Old ${i}`)
                )
            );
        }
        const { store, service } = createHarness({ storage, writerId: 'writer-new' });
        await service.start();
        store.setParameter('width', 10);
        await service.flush();
        const entries = await storage.list('file:///work/alpha');
        expect(entries.entries).toHaveLength(5);
        const records = entries.entries.map((entry) => entry.value as RecoveryRecord);
        expect(records.some((record) => record.draftId === 'old-0')).toBe(false);
        expect(records.some((record) => record.writerId === 'writer-new')).toBe(true);
        const listed = await service.listDrafts();
        expect(listed.drafts).toHaveLength(5);
        await service.dispose();
    });

    it('expires records after 7 days while retaining the only unreviewed draft and flags expired descriptors', async () => {
        const storage = new InMemoryRecoveryStorage();
        const now = BASE_TIME;
        const week = 7 * 24 * 60 * 60 * 1_000;
        await seedStoredRecord(
            storage,
            recordFor({ draftId: 'old', writerId: 'writer-old', updatedAt: now - week - 1_000 }, minimalDoc('Old'))
        );
        await seedStoredRecord(
            storage,
            recordFor({ draftId: 'new', writerId: 'writer-new-record', updatedAt: now - 1_000 }, minimalDoc('New'))
        );
        const harness = createHarness({ storage, writerId: 'writer-reader' });
        await harness.service.start();
        let listed = await harness.service.listDrafts({ now });
        expect(listed.drafts.map((draft) => draft.displayName)).toEqual(['New']);
        expect((await storage.list('file:///work/alpha')).entries).toHaveLength(1);
        await harness.service.dispose();

        const soleStorage = new InMemoryRecoveryStorage();
        await seedStoredRecord(
            soleStorage,
            recordFor({ draftId: 'sole', writerId: 'writer-sole', updatedAt: now - week - 1_000 }, minimalDoc('Sole'))
        );
        const soleHarness = createHarness({ storage: soleStorage, writerId: 'writer-reader-2' });
        await soleHarness.service.start();
        listed = await soleHarness.service.listDrafts({ now });
        expect(listed.drafts).toHaveLength(1);
        expect(listed.drafts[0].expired).toBe(true);
        expect(listed.drafts[0].statusLabel).toContain('Expired');
        expect(listed.warnings.join(' ')).toContain('one draft is always retained');
        expect(soleHarness.service.getLatestRecoverableDraft()).toBeUndefined();
        await soleHarness.service.dispose();
    });

    it('switches workspace scopes and clears cached/pending state', async () => {
        const storage = new InMemoryRecoveryStorage();
        const { store, service } = createHarness({ storage, workspaceId: 'file:///work/alpha', writerId: 'writer-scope' });
        await service.start();
        store.setParameter('width', 10);
        await service.flush();
        expect((await service.listDrafts()).drafts).toHaveLength(1);
        await service.setWorkspace({ id: 'file:///work/beta', label: 'Beta' });
        expect(service.getStatus().workspaceId).toBe('file:///work/beta');
        expect(await service.listDrafts()).toMatchObject({ ok: true, drafts: [] });
        expect((await storage.list('file:///work/alpha')).entries).toHaveLength(1);
        store.setParameter('width', 20);
        await service.flush();
        const beta = await service.listDrafts();
        expect(beta.drafts).toHaveLength(1);
        expect(beta.drafts[0].workspaceId).toBe('file:///work/beta');
        expect(beta.drafts[0].scopeLabel).toBe('Beta');
        await service.dispose();
    });

    it('stops timers/subscriptions on stop and can start again', async () => {
        const { store, storage, service } = createHarness({ writerId: 'writer-stop' });
        await service.start();
        store.setParameter('width', 10);
        await vi.advanceTimersByTimeAsync(1_000);
        await service.whenIdle();
        expect((await storage.list('file:///work/alpha')).entries).toHaveLength(1);
        await service.stop();
        expect(service.getStatus().started).toBe(false);
        store.setParameter('width', 11);
        await vi.advanceTimersByTimeAsync(2_000);
        await service.whenIdle();
        expect((await storage.list('file:///work/alpha')).entries).toHaveLength(1);
        const restarted = await service.start();
        expect(restarted.started).toBe(true);
        await service.flush();
        const record = (await storage.list('file:///work/alpha')).entries[0].value as RecoveryRecord;
        const doc = JSON.parse(record.documentJson) as NukeCadDocument;
        expect(doc.parameters.width).toBe(11);
        await service.dispose();
    });
});
