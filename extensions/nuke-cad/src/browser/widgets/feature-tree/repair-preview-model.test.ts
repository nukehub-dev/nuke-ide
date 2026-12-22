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
import type { NukeCadDocument } from '../../../common/cad-document';
import type { ReferenceResolutionResult } from '../../../common/nuke-cad-protocol';
import type { EdgeFingerprint, FaceFingerprint, TopologyRef } from '../../../common/topology-refs';
import { stampReferenceResults, type RepairPreviewProvenance, type RepairPreviewTessellation } from '../../geometry/repair-preview';
import {
    assessRepairCandidate,
    createRepairPreviewRequest,
    REPAIR_CANDIDATE_STALE_REASON,
    REPAIR_BUILD_FAILED_REASON,
    REPAIR_INVALID_FINGERPRINT_REASON,
    REPAIR_MISSING_FINGERPRINT_REASON,
    REPAIR_PREVIEW_UNAVAILABLE_TEXT,
    REPAIR_REFERENCE_CHANGED_REASON,
    REPAIR_REFERENCE_MISSING_REASON,
    REPAIR_RESULT_STALE_REASON,
    RepairPreviewRequestState,
    resolveTopologyRefAtPath,
    topologyRefSnapshotEqual
} from './repair-preview-model';

const rightFace: FaceFingerprint = { surfaceType: 'plane', area: 0.0025, center: [0.1, 0, 5], normal: [0, 0, 1] };
const leftFace: FaceFingerprint = { surfaceType: 'plane', area: 0.0025, center: [-0.1, 0, 5], normal: [0, 0, 1] };
const originalFace: FaceFingerprint = { surfaceType: 'plane', area: 0.01, center: [0, 0, 2], normal: [0, 0, 1] };
const edgeFp: EdgeFingerprint = {
    curveType: 'line',
    length: 5,
    start: [0.075, -0.025, 0],
    end: [0.075, -0.025, 5]
};
const edgeOriginal: EdgeFingerprint = {
    curveType: 'line',
    length: 4,
    start: [0, 0, 0],
    end: [0, 0, 4]
};

const provenance = (overrides: Partial<RepairPreviewProvenance> = {}): RepairPreviewProvenance => ({
    documentEpoch: 3,
    revision: 5,
    buildGeneration: 11,
    meshGeneration: 4,
    buildSucceeded: true,
    buildStamp: 'build-11',
    ...overrides
});

const faceRef: TopologyRef = { featureId: 'base', kind: 'face', fingerprint: originalFace };
const edgeRef: TopologyRef = { featureId: 'base', kind: 'edge', fingerprint: edgeOriginal };

const document: NukeCadDocument = {
    version: 3,
    name: 'Repair preview test',
    parameters: {},
    datums: [
        { id: 'dxy', kind: 'XY', name: 'XY' },
        { id: 'face', kind: 'face', name: 'Face', reference: faceRef }
    ],
    sketches: [{ id: 's1', name: 'Sketch', datumId: 'dxy', primitives: [], constraints: [], externalRefs: [faceRef] }],
    curves: [],
    bodies: [{ id: 'body-1', name: 'Body 1' }],
    features: [
        { id: 'base', name: 'Base', type: 'pad', body: 'body-1', sketchId: 's1', params: {}, suppressed: false, dependsOn: [] },
        { id: 'top', name: 'Top', type: 'pad', body: 'body-1', sketchId: 's1', params: {}, suppressed: false, dependsOn: ['base'] },
        {
            id: 'fillet1',
            name: 'Fillet',
            type: 'fillet',
            body: 'body-1',
            params: { edges: [edgeRef], radius: 0.1 },
            suppressed: false,
            dependsOn: ['base']
        }
    ]
};

const faceResult: ReferenceResolutionResult = {
    featureId: 'top',
    path: 'datum.face.reference',
    kind: 'face',
    status: 'ambiguous',
    candidateId: 'face_0012',
    score: 1,
    runnerUpScore: 0.95,
    candidates: [
        { candidateId: 'face_0012', score: 1, fingerprint: rightFace },
        { candidateId: 'face_0010', score: 1, fingerprint: leftFace }
    ]
};

const edgeResult: ReferenceResolutionResult = {
    featureId: 'fillet1',
    path: 'feature.fillet1.params.edges[0]',
    kind: 'edge',
    status: 'ambiguous',
    candidateId: 'edge_0005',
    score: 1,
    runnerUpScore: 0.98,
    candidates: [{ candidateId: 'edge_0005', score: 1, fingerprint: edgeFp }]
};

const tessellation: RepairPreviewTessellation = {
    faces: [
        { solidId: 1, faceId: 6, bodyId: 'body-1', fingerprint: rightFace },
        { solidId: 2, faceId: 3, bodyId: 'body-1', fingerprint: leftFace }
    ],
    edges: [
        {
            solidId: 1,
            edgeId: 1,
            bodyId: 'body-1',
            fingerprint: edgeFp,
            positions: new Float32Array([0.075, -0.025, 0, 0.075, -0.025, 5])
        },
        {
            solidId: 1,
            edgeId: 14,
            bodyId: 'body-1',
            fingerprint: edgeFp,
            positions: new Float32Array([0.075, -0.025, 5, 0.075, -0.025, 0])
        }
    ]
};

const stampedFaceResult = (): ReferenceResolutionResult =>
    stampReferenceResults([faceResult], provenance())[0] as ReferenceResolutionResult;

const stampedEdgeResult = (): ReferenceResolutionResult =>
    stampReferenceResults([edgeResult], provenance())[0] as ReferenceResolutionResult;

describe('repair preview model', () => {
    it('maps a current face candidate and builds a fully stamped request', () => {
        const result = stampedFaceResult();
        const originalReference = resolveTopologyRefAtPath(document, result.path);
        const candidate = result.candidates![0];
        const assessment = assessRepairCandidate({
            document,
            result,
            candidate,
            documentEpoch: 3,
            revision: 5,
            observedResults: { documentEpoch: 3, revision: 5 },
            originalReference,
            currentProvenance: provenance(),
            tessellation
        });
        expect(assessment.canApply).toBe(true);
        expect(assessment.applyFingerprint).toEqual(rightFace);
        expect(assessment.resolution).toMatchObject({
            status: 'unique',
            target: { kind: 'face', solidId: 1, faceId: 6, bodyId: 'body-1' }
        });
        expect(assessment.previewUnavailableText).toBeUndefined();
        expect(assessment.sourceFeatureId).toBe('base');
        expect(assessment.sourceBodyId).toBe('body-1');
        expect(assessment.requestTemplate).toBeDefined();
        const request = createRepairPreviewRequest(7, assessment.requestTemplate!);
        expect(request).toMatchObject({
            ownerToken: 7,
            documentEpoch: 3,
            revision: 5,
            buildGeneration: 11,
            meshGeneration: 4,
            buildStamp: 'build-11',
            featureId: 'top',
            path: 'datum.face.reference',
            kind: 'face',
            sourceFeatureId: 'base',
            sourceBodyId: 'body-1',
            candidateId: 'face_0012',
            candidateFingerprint: rightFace
        });
    });

    it('maps same-score candidates to their own rows without using candidate order', () => {
        const result = stampedFaceResult();
        const second = result.candidates![1];
        const assessment = assessRepairCandidate({
            document,
            result,
            candidate: second,
            documentEpoch: 3,
            revision: 5,
            observedResults: { documentEpoch: 3, revision: 5 },
            originalReference: resolveTopologyRefAtPath(document, result.path),
            currentProvenance: provenance(),
            tessellation
        });
        expect(assessment.canApply).toBe(true);
        expect(assessment.resolution).toMatchObject({ status: 'unique', target: { solidId: 2, faceId: 3 } });
        expect(second.score).toBe(result.candidates![0].score);
    });

    it('maps an ambiguous edge candidate collapsing its duplicate traversal rows', () => {
        const result = stampedEdgeResult();
        const assessment = assessRepairCandidate({
            document,
            result,
            candidate: result.candidates![0],
            documentEpoch: 3,
            revision: 5,
            observedResults: { documentEpoch: 3, revision: 5 },
            originalReference: resolveTopologyRefAtPath(document, result.path),
            currentProvenance: provenance(),
            tessellation
        });
        expect(assessment.canApply).toBe(true);
        expect(assessment.sourceFeatureId).toBe('base');
        expect(assessment.sourceBodyId).toBe('body-1');
        expect(assessment.resolution).toMatchObject({
            status: 'unique',
            matchingRowCount: 2,
            target: { kind: 'edge', solidId: 1, edgeId: 1, duplicateEdgeIds: [1, 14] }
        });
    });

    it('keeps textual repair and the unavailable fallback when current geometry cannot map', () => {
        const result = stampedFaceResult();
        const assessment = assessRepairCandidate({
            document,
            result,
            candidate: result.candidates![0],
            documentEpoch: 3,
            revision: 5,
            observedResults: { documentEpoch: 3, revision: 5 },
            originalReference: resolveTopologyRefAtPath(document, result.path),
            currentProvenance: provenance(),
            tessellation: { faces: [], edges: [] }
        });
        expect(assessment.canApply).toBe(true);
        expect(assessment.previewUnavailableText).toBe(REPAIR_PREVIEW_UNAVAILABLE_TEXT);
        expect(assessment.resolution).toMatchObject({ status: 'unavailable', reason: 'no-matching-row' });
        expect(assessment.requestTemplate?.resolution).toMatchObject({ status: 'unavailable', reason: 'no-matching-row' });

        const hidden = assessRepairCandidate({
            document,
            result,
            candidate: result.candidates![0],
            documentEpoch: 3,
            revision: 5,
            observedResults: { documentEpoch: 3, revision: 5 },
            originalReference: resolveTopologyRefAtPath(document, result.path),
            currentProvenance: provenance(),
            tessellation,
            isHidden: () => true
        });
        expect(hidden.canApply).toBe(true);
        expect(hidden.previewUnavailableText).toBe(REPAIR_PREVIEW_UNAVAILABLE_TEXT);
        expect(hidden.resolution).toMatchObject({ status: 'unavailable', reason: 'target-hidden' });
    });

    it('disables stale stamped results and stale legacy observation results', () => {
        const result = stampedFaceResult();
        const stale = assessRepairCandidate({
            document,
            result,
            candidate: result.candidates![0],
            documentEpoch: 3,
            revision: 6,
            observedResults: { documentEpoch: 3, revision: 5 },
            originalReference: resolveTopologyRefAtPath(document, result.path),
            currentProvenance: provenance({ revision: 6 }),
            tessellation
        });
        expect(stale.canApply).toBe(false);
        expect(stale.applyDisabledReason).toBe(REPAIR_RESULT_STALE_REASON);
        expect(stale.requestTemplate).toBeUndefined();
        expect(stale.resolution).toMatchObject({ status: 'unavailable', reason: 'stale-provenance' });

        const legacy = assessRepairCandidate({
            document,
            result: faceResult,
            candidate: faceResult.candidates![0],
            documentEpoch: 3,
            revision: 5,
            observedResults: { documentEpoch: 3, revision: 4 },
            originalReference: resolveTopologyRefAtPath(document, faceResult.path),
            currentProvenance: provenance(),
            tessellation
        });
        expect(legacy.canApply).toBe(false);
        expect(legacy.applyDisabledReason).toBe(REPAIR_RESULT_STALE_REASON);
        expect(legacy.requestTemplate).toBeUndefined();
    });

    it('disables apply for a failed build and for missing or invalid fingerprints', () => {
        const failedResult = stampReferenceResults([faceResult], provenance({ buildSucceeded: false }))[0] as ReferenceResolutionResult;
        const failed = assessRepairCandidate({
            document,
            result: failedResult,
            candidate: faceResult.candidates![0],
            documentEpoch: 3,
            revision: 5,
            observedResults: { documentEpoch: 3, revision: 5 },
            originalReference: resolveTopologyRefAtPath(document, failedResult.path),
            currentProvenance: provenance(),
            tessellation
        });
        expect(failed.canApply).toBe(false);
        expect(failed.applyDisabledReason).toBe(REPAIR_BUILD_FAILED_REASON);
        expect(failed.resolution).toMatchObject({ status: 'unavailable', reason: 'failed-build' });

        const missing = assessRepairCandidate({
            document,
            result: stampedFaceResult(),
            candidate: { candidateId: 'face_0001', score: 0.5 },
            documentEpoch: 3,
            revision: 5,
            observedResults: { documentEpoch: 3, revision: 5 },
            originalReference: resolveTopologyRefAtPath(document, faceResult.path),
            currentProvenance: provenance(),
            tessellation
        });
        expect(missing.canApply).toBe(false);
        expect(missing.applyDisabledReason).toBe(REPAIR_MISSING_FINGERPRINT_REASON);
        expect(missing.requestTemplate).toBeUndefined();

        const invalidResult: ReferenceResolutionResult = {
            ...faceResult,
            candidates: [{ candidateId: 'face_0001', score: 1, fingerprint: { ...rightFace, area: NaN } }]
        };
        const invalid = assessRepairCandidate({
            document,
            result: stampReferenceResults([invalidResult], provenance())[0],
            candidate: invalidResult.candidates![0],
            documentEpoch: 3,
            revision: 5,
            observedResults: { documentEpoch: 3, revision: 5 },
            originalReference: resolveTopologyRefAtPath(document, faceResult.path),
            currentProvenance: provenance(),
            tessellation
        });
        expect(invalid.canApply).toBe(false);
        expect(invalid.applyDisabledReason).toBe(REPAIR_INVALID_FINGERPRINT_REASON);
    });

    it('keeps legacy unstamped results textually repairable but preview unavailable', () => {
        const assessment = assessRepairCandidate({
            document,
            result: faceResult,
            candidate: faceResult.candidates![0],
            documentEpoch: 3,
            revision: 5,
            observedResults: { documentEpoch: 3, revision: 5 },
            originalReference: resolveTopologyRefAtPath(document, faceResult.path),
            currentProvenance: provenance(),
            tessellation
        });
        expect(assessment.canApply).toBe(true);
        expect(assessment.applyFingerprint).toEqual(rightFace);
        expect(assessment.previewUnavailableText).toBe(REPAIR_PREVIEW_UNAVAILABLE_TEXT);
        expect(assessment.resolution).toMatchObject({ status: 'unavailable', reason: 'missing-provenance' });
        expect(assessment.requestTemplate).toBeUndefined();
    });

    it('rechecks the original reference snapshot and current candidate membership', () => {
        const result = stampedFaceResult();
        const changedRef = assessRepairCandidate({
            document,
            result,
            candidate: result.candidates![0],
            documentEpoch: 3,
            revision: 5,
            observedResults: { documentEpoch: 3, revision: 5 },
            originalReference: { featureId: 'base', kind: 'face', fingerprint: { ...originalFace, center: [1, 0, 2] } },
            currentProvenance: provenance(),
            tessellation
        });
        expect(changedRef.canApply).toBe(false);
        expect(changedRef.applyDisabledReason).toBe(REPAIR_REFERENCE_CHANGED_REASON);

        const staleCandidate = assessRepairCandidate({
            document,
            result: { ...result, candidates: [{ candidateId: 'face_0012', score: 1, fingerprint: leftFace }] },
            candidate: result.candidates![0],
            documentEpoch: 3,
            revision: 5,
            observedResults: { documentEpoch: 3, revision: 5 },
            originalReference: resolveTopologyRefAtPath(document, result.path),
            currentProvenance: provenance(),
            tessellation
        });
        expect(staleCandidate.canApply).toBe(false);
        expect(staleCandidate.applyDisabledReason).toBe(REPAIR_CANDIDATE_STALE_REASON);

        const missingReference = assessRepairCandidate({
            document: { ...document, datums: document.datums.filter((datum) => datum.id !== 'face') },
            result,
            candidate: result.candidates![0],
            documentEpoch: 3,
            revision: 5,
            observedResults: { documentEpoch: 3, revision: 5 },
            originalReference: resolveTopologyRefAtPath(document, result.path),
            currentProvenance: provenance(),
            tessellation
        });
        expect(missingReference.canApply).toBe(false);
        expect(missingReference.applyDisabledReason).toBe(REPAIR_REFERENCE_MISSING_REASON);
    });

    it('resolves the document reference paths supported by the store', () => {
        expect(resolveTopologyRefAtPath(document, 'datum.face.reference')).toEqual(faceRef);
        expect(resolveTopologyRefAtPath(document, 'sketch.s1.externalRefs[0]')).toEqual(faceRef);
        expect(resolveTopologyRefAtPath(document, 'feature.fillet1.params.edges[0]')).toEqual(edgeRef);
        expect(resolveTopologyRefAtPath(document, 'feature.fillet1.params.face')).toBeUndefined();
        expect(resolveTopologyRefAtPath(document, 'unknown.path')).toBeUndefined();
        expect(topologyRefSnapshotEqual(faceRef, { ...faceRef, fingerprint: { ...originalFace } })).toBe(true);
        expect(topologyRefSnapshotEqual(faceRef, { ...faceRef, fingerprint: { ...originalFace, center: [1, 0, 2] } })).toBe(false);
    });

    it('invalidates only the owning request during rapid hover transitions', () => {
        const state = new RepairPreviewRequestState();
        const template = {
            featureId: 'top',
            path: 'datum.face.reference',
            kind: 'face' as const,
            candidateFingerprint: rightFace,
            provenance: provenance(),
            resolution: {
                status: 'unique' as const,
                target: { kind: 'face' as const, solidId: 1, rowId: 6, faceId: 6, fingerprint: rightFace },
                matchingRowCount: 1
            }
        };
        const first = state.issue('candidate-a', (token) => createRepairPreviewRequest(token, template));
        expect(first?.ownerToken).toBe(1);
        const second = state.issue('candidate-b', (token) => createRepairPreviewRequest(token, template));
        expect(second?.ownerToken).toBe(2);
        expect(state.release('candidate-a', first!.ownerToken)).toBe(false);
        expect(state.active).toBe(second);
        expect(state.release('candidate-b', second!.ownerToken)).toBe(true);
        expect(state.active).toBeUndefined();

        const sameKeyOne = state.issue('candidate-a', (token) => createRepairPreviewRequest(token, template));
        const sameKeyTwo = state.issue('candidate-a', (token) => createRepairPreviewRequest(token, template));
        expect(sameKeyOne?.ownerToken).toBe(3);
        expect(sameKeyTwo?.ownerToken).toBe(4);
        expect(state.release('candidate-a', sameKeyOne!.ownerToken)).toBe(false);
        expect(state.active).toBe(sameKeyTwo);
        expect(state.issue('candidate-b', () => undefined)).toBeUndefined();
        expect(state.active).toBeUndefined();
        expect(state.clear()).toBe(false);
    });
});
