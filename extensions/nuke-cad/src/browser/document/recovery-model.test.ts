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
import { NUKE_CAD_SCHEMA_VERSION, type NukeCadDocument, type SketchDef } from '../../common/cad-document';
import {
    DEFAULT_RECOVERY_POLICY,
    RECOVERY_RECORD_VERSION,
    canonicalRecoverySourceUri,
    collectRelativeAssetWarnings,
    decodeRecoveryRecord,
    describeRecoveryDraft,
    describeRecoveryDrafts,
    isRecoveryRecordExpired,
    makeRecoveryRecord,
    normalizeRecoveryWorkspaceId,
    parseRecoveryDocumentJson,
    parseRecoveryRecordKey,
    planRecoveryCapacity,
    planRecoveryRetention,
    recoveryDraftToken,
    recoveryDraftTokenMatches,
    recoveryRecordBytes,
    recoveryRecordKey,
    recoveryWriterLabel,
    resolveRecoveryPolicy,
    shouldClearRecoveryOnBoundary,
    shouldClearRecoveryOnSave,
    suggestedRecoveryCopyName,
    validateRecoverySketchEnvelope,
    type RecoveryRecord,
    type RecoveryRecordInput
} from './recovery-model';

function minimalDoc(name = 'Bracket', version = NUKE_CAD_SCHEMA_VERSION): NukeCadDocument {
    return {
        version,
        name,
        parameters: {},
        datums: [{ id: 'datum-xy', kind: 'XY', name: 'XY Plane' }],
        bodies: [],
        sketches: [],
        features: [],
        curves: []
    };
}

function sketch(id = 'sketch-1'): SketchDef {
    return {
        id,
        name: 'Sketch',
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

function makeRecord(overrides: Partial<RecoveryRecordInput> = {}): RecoveryRecord {
    const documentJson = overrides.documentJson ?? JSON.stringify(minimalDoc(), null, 2);
    const documentVersion = overrides.documentVersion ?? NUKE_CAD_SCHEMA_VERSION;
    return makeRecoveryRecord({
        workspaceId: 'file:///work/alpha',
        draftId: 'draft-1',
        writerId: 'writer-a',
        displayName: 'Bracket',
        createdAt: 1_000,
        updatedAt: 1_000,
        sequence: 1,
        documentEpoch: 3,
        revision: 4,
        dirty: true,
        stableSketchSequence: 0,
        documentVersion,
        documentJson,
        ...overrides
    });
}

function envelope(overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
    return {
        version: 1,
        mode: 'new',
        sketchId: 'sketch-1',
        datumId: 'datum-xy',
        baselineRevision: 4,
        baselineSequence: 2,
        sketch: sketch(),
        ...overrides
    };
}

describe('recovery-model validation and migration', () => {
    it('decodes valid records, keys, workspace/source identities, and preserves draft/writer identity separate from epoch', () => {
        expect(RECOVERY_RECORD_VERSION).toBe(1);
        expect(DEFAULT_RECOVERY_POLICY).toMatchObject({
            idleDelayMs: 1_000,
            maxDirtyIntervalMs: 5_000,
            maxRecordBytes: 8 * 1024 * 1024,
            maxWorkspaceBytes: 32 * 1024 * 1024,
            maxDraftsPerWorkspace: 5,
            retentionMs: 7 * 24 * 60 * 60 * 1_000
        });
        expect(resolveRecoveryPolicy({ maxDraftsPerWorkspace: 2.7, idleDelayMs: -5 })).toMatchObject({
            maxDraftsPerWorkspace: 2,
            idleDelayMs: 0
        });
        const record = makeRecord({ sourceUri: canonicalRecoverySourceUri('file:///work/alpha/Bracket.nuke-cad') });
        expect(record.sourceUri).toBe('file:///work/alpha/Bracket.nuke-cad');
        expect(canonicalRecoverySourceUri('file:///work/alpha/Bracket.nuke-cad')).toBe('file:///work/alpha/Bracket.nuke-cad');
        expect(canonicalRecoverySourceUri('file:///work/alpha/Bracket.py')).toBeUndefined();
        expect(normalizeRecoveryWorkspaceId(' file:///work/alpha ')).toBe('file:///work/alpha');
        expect(normalizeRecoveryWorkspaceId('')).toBeUndefined();
        expect(normalizeRecoveryWorkspaceId('bad\u0000workspace')).toBeUndefined();

        const key = recoveryRecordKey(record);
        expect(parseRecoveryRecordKey(key)).toEqual({
            workspaceId: 'file:///work/alpha',
            draftId: 'draft-1',
            writerId: 'writer-a'
        });
        expect(parseRecoveryRecordKey('not-json')).toBeUndefined();

        const decoded = decodeRecoveryRecord(record);
        expect(decoded.ok).toBe(true);
        if (!decoded.ok) {
            return;
        }
        expect(decoded.record.workspaceId).toBe('file:///work/alpha');
        expect(decoded.record.draftId).toBe('draft-1');
        expect(decoded.record.writerId).toBe('writer-a');
        expect(decoded.record.documentEpoch).toBe(3);
        expect(decoded.document.name).toBe('Bracket');
        expect(decoded.document.version).toBe(NUKE_CAD_SCHEMA_VERSION);
        expect(decoded.bytes).toBe(recoveryRecordBytes(decoded.record));
        expect(decodeRecoveryRecord(JSON.stringify(record)).ok).toBe(true);
    });

    it('rejects unsupported versions, malformed records, and invalid or unsupported documents', () => {
        const unsupported = { ...makeRecord(), version: 99 };
        const unsupportedResult = decodeRecoveryRecord(unsupported);
        expect(unsupportedResult.ok).toBe(false);
        if (!unsupportedResult.ok) {
            expect(unsupportedResult.reason).toBe('unsupported-version');
            expect(unsupportedResult.error).toContain('Unsupported recovery record version 99');
        }
        expect(decodeRecoveryRecord('{broken').ok).toBe(false);
        expect(decodeRecoveryRecord(null).ok).toBe(false);
        expect(decodeRecoveryRecord({ ...makeRecord(), workspaceId: '   ' }).ok).toBe(false);
        expect(decodeRecoveryRecord({ ...makeRecord(), sourceUri: 'file:///work/a.py' }).ok).toBe(false);
        expect(decodeRecoveryRecord({ ...makeRecord(), sequence: -1 }).ok).toBe(false);

        const futureDocument = makeRecord({
            documentJson: JSON.stringify(minimalDoc('Future', 99)),
            documentVersion: 99
        });
        const futureResult = decodeRecoveryRecord(futureDocument);
        expect(futureResult.ok).toBe(false);
        if (!futureResult.ok) {
            expect(futureResult.reason).toBe('invalid-document');
            expect(futureResult.error).toContain('Unsupported .nuke-cad schema version 99');
        }
        const invalidDocument = makeRecord({
            documentJson: JSON.stringify({ ...minimalDoc(), bodies: 'not-an-array' }, null, 2)
        });
        const invalidResult = decodeRecoveryRecord(invalidDocument);
        expect(invalidResult.ok).toBe(false);
        if (!invalidResult.ok) {
            expect(invalidResult.reason).toBe('invalid-document');
        }
        expect(decodeRecoveryRecord({ ...makeRecord(), documentVersion: 2 }).ok).toBe(false);
    });

    it('migrates legacy documents on decode and restore validation', () => {
        const legacy = minimalDoc('Legacy', 2);
        const record = makeRecord({ documentJson: JSON.stringify(legacy, null, 2), documentVersion: 2 });
        const decoded = decodeRecoveryRecord(record);
        expect(decoded.ok).toBe(true);
        if (!decoded.ok) {
            return;
        }
        expect(decoded.migratedFrom).toBe(2);
        expect(decoded.document.version).toBe(NUKE_CAD_SCHEMA_VERSION);
        expect(decoded.record.documentVersion).toBe(2);
        const parsed = parseRecoveryDocumentJson(record.documentJson);
        expect(parsed.ok).toBe(true);
        if (parsed.ok) {
            expect(parsed.migratedFrom).toBe(2);
            expect(parsed.document.version).toBe(NUKE_CAD_SCHEMA_VERSION);
        }
        expect(parseRecoveryDocumentJson('{').ok).toBe(false);
        expect(parseRecoveryDocumentJson('{"version":99}').ok).toBe(false);
    });

    it('validates the sketch envelope separately and drops invalid sketch data without poisoning the base', () => {
        const valid = validateRecoverySketchEnvelope(envelope(), minimalDoc());
        expect(valid.ok).toBe(true);
        if (valid.ok) {
            expect(valid.envelope.mode).toBe('new');
            expect(valid.envelope.sketchId).toBe('sketch-1');
            expect(valid.envelope.baselineRevision).toBe(4);
            expect(valid.envelope.baselineSequence).toBe(2);
        }
        expect(validateRecoverySketchEnvelope(envelope({ version: 2 }), minimalDoc()).ok).toBe(false);
        expect(validateRecoverySketchEnvelope(envelope({ mode: 'other' }), minimalDoc()).ok).toBe(false);
        expect(validateRecoverySketchEnvelope(envelope({ sketchId: 'other' }), minimalDoc()).ok).toBe(false);
        expect(validateRecoverySketchEnvelope(envelope({ datumId: 'other' }), minimalDoc()).ok).toBe(false);

        const withBadSketch = makeRecord({ sketch: envelope({ sketch: { ...sketch(), dimensions: [{ bad: true }] } }) as never });
        const decoded = decodeRecoveryRecord(withBadSketch);
        expect(decoded.ok).toBe(true);
        if (decoded.ok) {
            expect(decoded.document.name).toBe('Bracket');
            expect(decoded.sketch).toBeUndefined();
            expect(decoded.warnings.some((warning) => warning.includes('Sketch snapshot could not be restored'))).toBe(true);
        }

        const validWithSketch = decodeRecoveryRecord(makeRecord({ sketch: envelope() as never }));
        expect(validWithSketch.ok).toBe(true);
        if (validWithSketch.ok) {
            expect(validWithSketch.sketch?.sketchId).toBe('sketch-1');
            expect(validWithSketch.sketch?.mode).toBe('new');
        }
    });
});

describe('recovery-model capacity, expiry, descriptors, and save boundaries', () => {
    it('enforces per-record 8 MiB, workspace 32 MiB, and 5-draft limits while protecting live/protected drafts', () => {
        const policy = DEFAULT_RECOVERY_POLICY;
        const hugeRecord = makeRecord({
            draftId: 'huge',
            documentJson: JSON.stringify({ ...minimalDoc(), name: 'x'.repeat(8 * 1024 * 1024) })
        });
        const hugePlan = planRecoveryCapacity({
            existing: [],
            incoming: hugeRecord,
            policy,
            now: 1_000
        });
        expect(hugePlan.accepted).toBe(false);
        expect(hugePlan.reason).toBe('record-too-large');
        expect(hugePlan.evictions).toHaveLength(0);

        const records = Array.from({ length: 6 }, (_value, index) =>
            makeRecord({ draftId: `draft-${index}`, writerId: `writer-${index}`, updatedAt: 1_000 + index, createdAt: 1_000 + index })
        );
        const incoming = records[5];
        const countPlan = planRecoveryCapacity({
            existing: records.slice(0, 5),
            incoming,
            policy,
            now: 2_000
        });
        expect(countPlan.accepted).toBe(true);
        expect(countPlan.evictions.map((record) => record.draftId)).toEqual(['draft-0']);
        expect(countPlan.evictions).toHaveLength(1);

        // The live leased writer and incoming protected draft are not evicted,
        // even when protected entries exceed the configured limit.
        const live = makeRecord({ draftId: 'live', writerId: 'writer-live', updatedAt: 500, leaseExpiresAt: 9_999 });
        const livePlan = planRecoveryCapacity({
            existing: [
                { ...records[0], leaseExpiresAt: 9_999 },
                { ...records[1], leaseExpiresAt: 9_999 }
            ],
            incoming: live,
            policy: { ...policy, maxDraftsPerWorkspace: 1 },
            now: 1_000
        });
        expect(livePlan.accepted).toBe(true);
        expect(livePlan.evictions).toHaveLength(0);
        expect(livePlan.reason).toBe('capacity-retained-over-limit');
        expect(livePlan.warnings.join(' ')).toContain('preserved');

        // The 32 MiB workspace byte limit evicts oldest evictable drafts to fit.
        const largeJson = (seed: string): string => JSON.stringify({ ...minimalDoc(seed), name: 'x'.repeat(7_600_000) }, null, 2);
        const largeExisting = [0, 1, 2, 3].map((index) =>
            makeRecord({
                draftId: `large-${index}`,
                writerId: `large-writer-${index}`,
                updatedAt: 1_000 + index,
                createdAt: 1_000 + index,
                documentJson: largeJson(`large-${index}`)
            })
        );
        const largeIncoming = makeRecord({
            draftId: 'large-new',
            writerId: 'large-writer-new',
            updatedAt: 2_000,
            createdAt: 2_000,
            documentJson: largeJson('large-new')
        });
        expect(recoveryRecordBytes(largeIncoming)).toBeLessThanOrEqual(policy.maxRecordBytes);
        const bytePlan = planRecoveryCapacity({
            existing: largeExisting,
            incoming: largeIncoming,
            policy: { ...policy, maxDraftsPerWorkspace: 10 },
            now: 3_000
        });
        expect(bytePlan.accepted).toBe(true);
        expect(bytePlan.evictions.map((record) => record.draftId)).toEqual(['large-0']);
        expect(bytePlan.totalBytes).toBeLessThanOrEqual(policy.maxWorkspaceBytes);

        // Explicit protected keys are never evicted either.
        const protectedKey = recoveryRecordKey(records[0]);
        const protectedPlan = planRecoveryCapacity({
            existing: [records[0]],
            incoming: makeRecord({ draftId: 'new', writerId: 'writer-new' }),
            policy: { ...policy, maxWorkspaceBytes: 1 },
            now: 2_000,
            protectedKeys: new Set([protectedKey])
        });
        expect(protectedPlan.evictions.some((record) => record.draftId === 'draft-0')).toBe(false);
        expect(protectedPlan.reason).toBe('capacity-retained-over-limit');
    });

    it('expires old drafts without silently evicting the only draft and respects future/skewed timestamps', () => {
        const policy = { ...DEFAULT_RECOVERY_POLICY, retentionMs: 1_000 };
        const old = makeRecord({ draftId: 'old', updatedAt: 1_000 });
        const older = makeRecord({ draftId: 'older', updatedAt: 500 });
        const future = makeRecord({ draftId: 'future', updatedAt: 5_000 });
        expect(isRecoveryRecordExpired(old, policy, 2_100)).toBe(true);
        expect(isRecoveryRecordExpired(old, policy, 1_500)).toBe(false);
        expect(isRecoveryRecordExpired(future, policy, 2_100)).toBe(false);

        const sole = planRecoveryRetention([old], policy, 5_000);
        expect(sole.delete).toHaveLength(0);
        expect(sole.keep).toHaveLength(1);
        expect(sole.warnings.join(' ')).toContain('one draft is always retained');

        const multiple = planRecoveryRetention([older, old, future], policy, 5_000);
        expect(multiple.delete.map((record) => record.draftId).sort()).toEqual(['old', 'older']);
        expect(multiple.keep.map((record) => record.draftId)).toEqual(['future']);

        const protectedOld = planRecoveryRetention([older, old], policy, 5_000, new Set([recoveryRecordKey(old)]));
        expect(protectedOld.delete.map((record) => record.draftId)).toEqual(['older']);
    });

    it('describes saved/untitled origin, source-changed warnings, relative assets, duplicate writer copies, and suggested copy names', () => {
        expect(suggestedRecoveryCopyName('Bracket')).toBe('Bracket recovered.nuke-cad');
        expect(suggestedRecoveryCopyName('Bracket', ['Bracket recovered.nuke-cad'])).toBe('Bracket recovered 2.nuke-cad');
        expect(recoveryWriterLabel('writer-a')).toBe('writer-a');
        expect(recoveryWriterLabel('1234567890abcdef')).toBe('abcdef');

        const saved = decodeRecoveryRecord(
            makeRecord({
                sourceUri: 'file:///work/alpha/Bracket.nuke-cad',
                sourceVersion: 'v1',
                updatedAt: 2_000
            })
        );
        expect(saved.ok).toBe(true);
        if (!saved.ok) {
            return;
        }
        const descriptor = describeRecoveryDraft(saved, {
            now: 3_000,
            policy: DEFAULT_RECOVERY_POLICY,
            workspaceLabel: 'Alpha',
            currentSourceVersions: { 'file:///work/alpha/Bracket.nuke-cad': 'v2' }
        });
        expect(descriptor.origin).toBe('saved');
        expect(descriptor.originLabel).toBe('Saved document');
        expect(descriptor.sourceLabel).toBe('Bracket.nuke-cad');
        expect(descriptor.sourceStatus).toBe('changed');
        expect(descriptor.sourceChanged).toBe(true);
        expect(descriptor.sourceWarning).toContain('source file changed');
        expect(descriptor.scopeLabel).toBe('Alpha');
        expect(descriptor.statusLabel).toContain('Recoverable');
        expect(descriptor.token).toEqual({ draftId: 'draft-1', writerId: 'writer-a', sequence: 1, updatedAt: 2_000 });

        const untitled = decodeRecoveryRecord(makeRecord({ displayName: 'Untitled model' }));
        expect(untitled.ok).toBe(true);
        if (!untitled.ok) {
            return;
        }
        const untitledDescriptor = describeRecoveryDraft(untitled, { now: 3_000 });
        expect(untitledDescriptor.origin).toBe('untitled');
        expect(untitledDescriptor.originLabel).toBe('Untitled document');
        expect(untitledDescriptor.sourceStatus).toBe('untitled');
        expect(untitledDescriptor.suggestedCopyName).toBe('Untitled model recovered.nuke-cad');

        const writerA = decodeRecoveryRecord(makeRecord({ draftId: 'a', writerId: 'writer-aaaaaa', updatedAt: 2_000 }));
        const writerB = decodeRecoveryRecord(makeRecord({ draftId: 'b', writerId: 'writer-bbbbbb', updatedAt: 1_500 }));
        expect(writerA.ok && writerB.ok).toBe(true);
        if (!writerA.ok || !writerB.ok) {
            return;
        }
        const descriptors = describeRecoveryDrafts([writerA, writerB], {
            now: 3_000,
            writerLabels: { 'writer-aaaaaa': 'Window A', 'writer-bbbbbb': 'Window B' }
        });
        expect(descriptors).toHaveLength(2);
        expect(descriptors[0].draftName).toBe('Bracket (Window A)');
        expect(descriptors[1].draftName).toBe('Bracket (Window B)');
        expect(descriptors[0].suggestedCopyName).not.toBe(descriptors[1].suggestedCopyName);
        expect(descriptors[0].writerLabel).toBe('Window A');

        const withImport = minimalDoc('Import');
        withImport.features = [
            {
                id: 'feature-import',
                name: 'Import',
                type: 'import',
                body: 'body-1',
                params: { sourcePath: './parts/blanket.step' },
                suppressed: false,
                dependsOn: []
            } as never
        ];
        expect(collectRelativeAssetWarnings(withImport)).toEqual([
            "References relative CAD asset './parts/blanket.step'; keep the original document folder accessible."
        ]);
    });

    it('uses exact draft tokens for stale list actions and clears only matching save/boundary revisions without unfinished sketches', () => {
        const record = makeRecord({ updatedAt: 2_000, sequence: 3 });
        const token = recoveryDraftToken(record);
        expect(recoveryDraftTokenMatches(record, token)).toBe(true);
        expect(recoveryDraftTokenMatches({ ...record, sequence: 4 }, token)).toBe(false);
        expect(recoveryDraftTokenMatches({ ...record, updatedAt: 2_001 }, token)).toBe(false);
        expect(recoveryDraftTokenMatches(record, undefined)).toBe(true);

        const saved = decodeRecoveryRecord(record);
        expect(saved.ok).toBe(true);
        if (!saved.ok) {
            return;
        }
        const savedJson = record.documentJson;
        const saveTarget = {
            workspaceId: record.workspaceId,
            writerId: record.writerId,
            revision: record.revision,
            documentJson: savedJson
        };
        expect(shouldClearRecoveryOnSave(saved, saveTarget)).toBe(true);
        expect(shouldClearRecoveryOnSave(saved, { ...saveTarget, revision: record.revision + 1 })).toBe(false);
        expect(
            shouldClearRecoveryOnSave(saved, {
                ...saveTarget,
                documentJson: JSON.stringify(minimalDoc('Other'), null, 2)
            })
        ).toBe(false);
        expect(shouldClearRecoveryOnSave(saved, { ...saveTarget, writerId: 'writer-b' })).toBe(false);
        expect(shouldClearRecoveryOnBoundary(saved, saveTarget)).toBe(true);

        const withSketch = decodeRecoveryRecord(makeRecord({ sketch: envelope() as never }));
        expect(withSketch.ok).toBe(true);
        if (withSketch.ok) {
            expect(shouldClearRecoveryOnSave(withSketch, saveTarget)).toBe(false);
            expect(shouldClearRecoveryOnBoundary(withSketch, saveTarget)).toBe(false);
        }
    });
});
