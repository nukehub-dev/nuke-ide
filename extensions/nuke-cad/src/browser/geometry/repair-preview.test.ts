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
import type { ReferenceResolutionResult } from '../../common/nuke-cad-protocol';
import type { EdgeFingerprint, FaceFingerprint } from '../../common/topology-refs';
import {
    edgeFingerprintsEquivalent,
    faceFingerprintsEquivalent,
    readRepairPreviewProvenance,
    repairPreviewProvenanceKey,
    repairPreviewProvenanceMatches,
    resolveRepairPreviewCandidate,
    sampledPolylinesEquivalent,
    stampReferenceResults,
    type RepairPreviewEdgeRow,
    type RepairPreviewFaceRow,
    type RepairPreviewProvenance,
    type RepairPreviewResolution,
    type RepairPreviewResolutionContext,
    type RepairPreviewTessellation,
    type RepairReferenceCandidate
} from './repair-preview';

const face = (center: [number, number, number], overrides: Partial<FaceFingerprint> = {}): FaceFingerprint => ({
    surfaceType: 'plane',
    area: 12,
    center,
    normal: [0, 0, 1],
    ...overrides
});

const edge = (
    start: [number, number, number],
    end: [number, number, number],
    overrides: Partial<EdgeFingerprint> = {}
): EdgeFingerprint => ({
    curveType: 'line',
    length: 5,
    start,
    end,
    ...overrides
});

const provenance = (overrides: Partial<RepairPreviewProvenance> = {}): RepairPreviewProvenance => ({
    documentEpoch: 2,
    revision: 4,
    buildGeneration: 9,
    meshGeneration: 3,
    buildSucceeded: true,
    buildStamp: 'build-9',
    ...overrides
});

const faceRow = (
    solidId: number,
    faceId: number,
    fingerprint: FaceFingerprint | undefined,
    bodyId: string | null = 'body-1',
    instanceId?: string
): RepairPreviewFaceRow => ({ solidId, faceId, bodyId: bodyId === null ? undefined : bodyId, instanceId, fingerprint });

const edgeRow = (
    solidId: number,
    edgeId: number,
    fingerprint: EdgeFingerprint | undefined,
    positions: number[],
    bodyId: string | undefined = 'body-1',
    instanceId?: string
): RepairPreviewEdgeRow => ({
    solidId,
    edgeId,
    bodyId,
    instanceId,
    fingerprint,
    positions: new Float32Array(positions),
    pointCount: positions.length / 3
});

const tessellation = (faces: RepairPreviewFaceRow[], edges: RepairPreviewEdgeRow[] = []): RepairPreviewTessellation => ({
    faces,
    edges
});

const candidate = (
    kind: 'face' | 'edge',
    fingerprint: FaceFingerprint | EdgeFingerprint | undefined,
    overrides: Partial<RepairReferenceCandidate> = {}
): RepairReferenceCandidate => ({
    featureId: 'top',
    path: kind === 'face' ? 'datum.face.reference' : 'feature.fillet1.params.edges[0]',
    sourceFeatureId: 'base',
    sourceBodyId: 'body-1',
    kind,
    fingerprint,
    candidateId: kind === 'face' ? 'face_0012' : 'edge_0005',
    score: 1,
    provenance: provenance(),
    ...overrides
});

function expectUnavailable(resolution: RepairPreviewResolution, reason: string): void {
    expect(resolution.status).toBe('unavailable');
    if (resolution.status === 'unavailable') {
        expect(resolution.reason).toBe(reason);
        expect('target' in resolution).toBe(false);
    }
}

describe('repair preview geometry mapping', () => {
    describe('provenance', () => {
        it('requires matching accepted-build stamps', () => {
            const fp = face([0, 0, 1]);
            const tess = tessellation([faceRow(1, 1, fp)]);

            expectUnavailable(
                resolveRepairPreviewCandidate(candidate('face', fp, { provenance: undefined }), {
                    currentProvenance: provenance(),
                    tessellation: tess
                }),
                'missing-provenance'
            );
            expectUnavailable(resolveRepairPreviewCandidate(candidate('face', fp), { tessellation: tess }), 'missing-provenance');
            for (const stale of [
                provenance({ documentEpoch: 1 }),
                provenance({ revision: 3 }),
                provenance({ buildGeneration: 8 }),
                provenance({ meshGeneration: 2 }),
                provenance({ buildStamp: 'other' })
            ]) {
                expectUnavailable(
                    resolveRepairPreviewCandidate(candidate('face', fp, { provenance: stale }), {
                        currentProvenance: provenance(),
                        tessellation: tess
                    }),
                    'stale-provenance'
                );
            }
            expectUnavailable(
                resolveRepairPreviewCandidate(candidate('face', fp, { provenance: provenance({ buildSucceeded: false }) }), {
                    currentProvenance: provenance(),
                    tessellation: tess
                }),
                'failed-build'
            );
            expectUnavailable(
                resolveRepairPreviewCandidate(candidate('face', fp), {
                    currentProvenance: provenance({ buildSucceeded: false }),
                    tessellation: tess
                }),
                'failed-build'
            );
        });

        it('stamps reference results without mutating them and reads legacy payloads safely', () => {
            const results: ReferenceResolutionResult[] = [
                { featureId: 'top', path: 'datum.face.reference', kind: 'face', status: 'ambiguous', candidates: [] }
            ];
            const stamped = stampReferenceResults(results, provenance());
            expect(readRepairPreviewProvenance(results[0])).toBeUndefined();
            expect(readRepairPreviewProvenance(stamped[0])).toEqual(provenance());
            expect('provenance' in results[0]).toBe(false);
            expect(repairPreviewProvenanceMatches(provenance(), provenance())).toBe(true);
            expect(repairPreviewProvenanceMatches(provenance(), provenance({ revision: 5 }))).toBe(false);
            expect(repairPreviewProvenanceKey(undefined)).toBe('none');
            expect(repairPreviewProvenanceKey(provenance())).toContain('2:4:9:3:ok:build-9');
            expect(repairPreviewProvenanceKey({ ...provenance(), revision: Number.NaN })).toBe('none');
        });
    });

    describe('normalized fingerprint matching', () => {
        it('matches face fingerprints within tight type-specific tolerances', () => {
            const base = face([1, 2, 3]);
            expect(faceFingerprintsEquivalent(base, face([1 + 5e-7, 2, 3]))).toBe(true);
            expect(faceFingerprintsEquivalent(base, face([1 + 1e-4, 2, 3]))).toBe(false);
            expect(faceFingerprintsEquivalent(base, face([1, 2, 3], { area: 12 + 5e-8 }))).toBe(true);
            expect(faceFingerprintsEquivalent(base, face([1, 2, 3], { area: 12.1 }))).toBe(false);
            expect(faceFingerprintsEquivalent(base, face([1, 2, 3], { surfaceType: 'cylinder' }))).toBe(false);
            expect(faceFingerprintsEquivalent(base, face([1, 2, 3], { normal: [0, 0, -1] }))).toBe(false);
            expect(faceFingerprintsEquivalent(base, face([1, 2, 3], { normal: undefined }))).toBe(false);
        });

        it('normalizes cylindrical axis direction reversal but not plane normals', () => {
            const cylinder = face([0, 0, 1], {
                surfaceType: 'cylinder',
                normal: undefined,
                axis: { origin: [0, 0, 0], direction: [0, 0, 1] },
                radius: 2
            });
            const reversedAxis = face([0, 0, 1], {
                surfaceType: 'cylinder',
                normal: undefined,
                axis: { origin: [0, 0, 0], direction: [0, 0, -1] },
                radius: 2
            });
            expect(faceFingerprintsEquivalent(cylinder, reversedAxis)).toBe(true);
            expect(
                faceFingerprintsEquivalent(
                    cylinder,
                    face([0, 0, 1], {
                        surfaceType: 'cylinder',
                        normal: undefined,
                        axis: { origin: [0, 0, 1], direction: [0, 0, 1] },
                        radius: 2
                    })
                )
            ).toBe(false);
        });

        it('normalizes reversed edge endpoints only as a complete swap', () => {
            const forward = edge([0, 0, 0], [5, 0, 0]);
            expect(edgeFingerprintsEquivalent(forward, edge([5, 0, 0], [0, 0, 0]))).toBe(true);
            expect(edgeFingerprintsEquivalent(forward, edge([0, 0, 0], [5, 0, 0], { length: 5 + 5e-6 }))).toBe(true);
            expect(edgeFingerprintsEquivalent(forward, edge([0, 0, 0], [5, 0, 0], { length: 5.1 }))).toBe(false);
            expect(edgeFingerprintsEquivalent(forward, edge([5, 0, 0], [5, 0, 0]))).toBe(false);
            expect(edgeFingerprintsEquivalent(forward, edge([0, 0, 0], [5, 0, 1]))).toBe(false);
            expect(edgeFingerprintsEquivalent(forward, edge([0, 0, NaN], [5, 0, 0]))).toBe(false);
        });

        it('compares sampled paths directly or reversed within tolerance', () => {
            const first = new Float32Array([0, 0, 0, 1, 0, 0, 2, 0, 0]);
            const reversed = new Float32Array([2, 0, 0, 1, 0, 0, 0, 0, 0]);
            const drifted = new Float32Array([0, 0, 0, 1 + 5e-6, 0, 0, 2, 0, 0]);
            expect(sampledPolylinesEquivalent(first, reversed)).toBe(true);
            expect(sampledPolylinesEquivalent(first, drifted)).toBe(true);
            expect(sampledPolylinesEquivalent(first, new Float32Array([0, 0, 0, 1, 1, 0, 2, 0, 0]))).toBe(false);
            expect(sampledPolylinesEquivalent(first, new Float32Array([0, 0, 0, 2, 0, 0]))).toBe(false);
            expect(sampledPolylinesEquivalent(first, new Float32Array([0, 0, NaN, 1, 0, 0, 2, 0, 0]))).toBe(false);
            expect(sampledPolylinesEquivalent(undefined, first)).toBe(false);
        });
    });

    describe('face mapping', () => {
        const right = face([0.1, 0, 5]);
        const left = face([-0.1, 0, 5]);
        const side = face([0.075, 0, 2.5], { normal: [-1, 0, 0], area: 0.25 });

        it('maps by fingerprint even when candidate ids are arbitrary ordinals', () => {
            const tess = tessellation([faceRow(1, 6, right), faceRow(2, 3, left), faceRow(1, 4, side), faceRow(2, 5, side)]);
            const result = resolveRepairPreviewCandidate(candidate('face', right, { candidateId: 'face_9999', score: 0.5 }), {
                currentProvenance: provenance(),
                tessellation: tess
            });
            expect(result).toMatchObject({
                status: 'unique',
                matchingRowCount: 1,
                target: { kind: 'face', solidId: 1, rowId: 6, faceId: 6, bodyId: 'body-1' }
            });
            const sameScoreOther = resolveRepairPreviewCandidate(candidate('face', left, { candidateId: 'face_9999', score: 0.5 }), {
                currentProvenance: provenance(),
                tessellation: tess
            });
            expect(sameScoreOther).toMatchObject({ status: 'unique', target: { solidId: 2, faceId: 3 } });
        });

        it('scopes to the source body when known and reports ambiguity across bodies/solids', () => {
            const tess = tessellation([faceRow(1, 6, right, 'body-1'), faceRow(2, 2, right, 'body-2')]);
            expect(
                resolveRepairPreviewCandidate(candidate('face', right, { sourceBodyId: 'body-1' }), {
                    currentProvenance: provenance(),
                    tessellation: tess
                })
            ).toMatchObject({ status: 'unique', target: { solidId: 1, faceId: 6 } });
            const ambiguous = resolveRepairPreviewCandidate(candidate('face', right, { sourceBodyId: undefined }), {
                currentProvenance: provenance(),
                tessellation: tess
            });
            expect(ambiguous.status).toBe('ambiguous');
            if (ambiguous.status === 'ambiguous') {
                expect(ambiguous.reason).toBe('multiple-solids');
                expect(ambiguous.targets).toHaveLength(2);
            }
            const sameBodyTwoSolids = resolveRepairPreviewCandidate(candidate('face', right), {
                currentProvenance: provenance(),
                tessellation: tessellation([faceRow(1, 6, right), faceRow(2, 3, right)])
            });
            expect(sameBodyTwoSolids).toMatchObject({ status: 'ambiguous', reason: 'multiple-solids' });
            const coincident = resolveRepairPreviewCandidate(candidate('face', right), {
                currentProvenance: provenance(),
                tessellation: tessellation([faceRow(1, 6, right), faceRow(1, 8, right)])
            });
            expect(coincident).toMatchObject({ status: 'ambiguous', reason: 'coincident-components' });
        });

        it('treats different occurrences as ambiguous unless the source occurrence scopes them', () => {
            const tess = tessellation([faceRow(1, 6, right, 'body-1', 'inst-a'), faceRow(2, 6, right, 'body-1', 'inst-b')]);
            const ambiguous = resolveRepairPreviewCandidate(candidate('face', right, { sourceBodyId: undefined }), {
                currentProvenance: provenance(),
                tessellation: tess
            });
            expect(ambiguous).toMatchObject({ status: 'ambiguous', reason: 'multiple-occurrences' });
            const scoped = resolveRepairPreviewCandidate(
                candidate('face', right, { sourceBodyId: undefined, sourceOccurrenceId: 'inst-b' }),
                { currentProvenance: provenance(), tessellation: tess }
            );
            expect(scoped).toMatchObject({
                status: 'unique',
                target: { solidId: 2, occurrenceId: 'inst-b' }
            });
        });

        it('accepts tiny numeric drift but rejects a different face within tolerance bounds', () => {
            const tess = tessellation([faceRow(1, 6, right)]);
            expect(
                resolveRepairPreviewCandidate(candidate('face', face([0.1 + 5e-7, 0, 5])), {
                    currentProvenance: provenance(),
                    tessellation: tess
                }).status
            ).toBe('unique');
            expectUnavailable(
                resolveRepairPreviewCandidate(candidate('face', face([0.1 + 1e-4, 0, 5])), {
                    currentProvenance: provenance(),
                    tessellation: tess
                }),
                'no-matching-row'
            );
        });

        it('honors hidden and section visibility hooks', () => {
            const tess = tessellation([faceRow(1, 6, right)]);
            expectUnavailable(
                resolveRepairPreviewCandidate(candidate('face', right), {
                    currentProvenance: provenance(),
                    tessellation: tess,
                    hiddenSolidIds: [1]
                }),
                'target-hidden'
            );
            expectUnavailable(
                resolveRepairPreviewCandidate(candidate('face', right), {
                    currentProvenance: provenance(),
                    tessellation: tess,
                    visibility: { isHidden: () => true }
                }),
                'target-hidden'
            );
            expectUnavailable(
                resolveRepairPreviewCandidate(candidate('face', right), {
                    currentProvenance: provenance(),
                    tessellation: tess,
                    visibility: { isSectionClipped: () => true }
                }),
                'target-section-clipped'
            );
        });

        it('returns explicit unavailable reasons for legacy, scope, fingerprint and geometry failures', () => {
            const tess = tessellation([faceRow(1, 6, right)]);
            const context: RepairPreviewResolutionContext = { currentProvenance: provenance(), tessellation: tess };
            expectUnavailable(resolveRepairPreviewCandidate(candidate('face', undefined), context), 'missing-fingerprint');
            expectUnavailable(resolveRepairPreviewCandidate(candidate('face', face([NaN, 0, 0])), context), 'invalid-fingerprint');
            expectUnavailable(
                resolveRepairPreviewCandidate(candidate('face', right), {
                    currentProvenance: provenance(),
                    tessellation: undefined
                }),
                'missing-tessellation'
            );
            expectUnavailable(
                resolveRepairPreviewCandidate(candidate('face', right), {
                    currentProvenance: provenance(),
                    tessellation: tessellation([faceRow(1, 6, undefined)])
                }),
                'legacy-tessellation'
            );
            expectUnavailable(
                resolveRepairPreviewCandidate(candidate('face', right), {
                    currentProvenance: provenance(),
                    tessellation: tessellation([faceRow(1, 6, left)])
                }),
                'no-matching-row'
            );
            expectUnavailable(
                resolveRepairPreviewCandidate(candidate('face', right, { sourceBodyId: 'body-2' }), {
                    currentProvenance: provenance(),
                    tessellation: tess
                }),
                'no-matching-row'
            );
            expectUnavailable(
                resolveRepairPreviewCandidate(candidate('face', right, { sourceOccurrenceId: 'inst-a' }), {
                    currentProvenance: provenance(),
                    tessellation: tess
                }),
                'missing-scope-metadata'
            );
            const noBody = tessellation([faceRow(1, 6, right, null)]);
            expectUnavailable(
                resolveRepairPreviewCandidate(candidate('face', right), {
                    currentProvenance: provenance(),
                    tessellation: noBody
                }),
                'missing-scope-metadata'
            );
        });
    });

    describe('edge mapping', () => {
        const vertical = edge([0.075, -0.025, 0], [0.075, -0.025, 5]);
        const path = [0.075, -0.025, 0, 0.075, -0.025, 2.5, 0.075, -0.025, 5];

        it('collapses duplicate traversal rows only when solid, occurrence, fingerprint and path agree', () => {
            const reversedPath = [path[6], path[7], path[8], path[3], path[4], path[5], path[0], path[1], path[2]];
            const tess = tessellation(
                [],
                [edgeRow(1, 14, vertical, path), edgeRow(1, 1, vertical, reversedPath), edgeRow(2, 3, vertical, path, 'body-2')]
            );
            const result = resolveRepairPreviewCandidate(candidate('edge', vertical, { sourceBodyId: 'body-1' }), {
                currentProvenance: provenance(),
                tessellation: tess
            });
            expect(result).toMatchObject({
                status: 'unique',
                matchingRowCount: 2,
                target: { kind: 'edge', solidId: 1, rowId: 1, edgeId: 1, duplicateEdgeIds: [1, 14] }
            });
            const noBodyScope = resolveRepairPreviewCandidate(candidate('edge', vertical, { sourceBodyId: undefined }), {
                currentProvenance: provenance(),
                tessellation: tess
            });
            expect(noBodyScope).toMatchObject({ status: 'ambiguous', reason: 'multiple-solids' });
        });

        it('never collapses duplicate rows whose sampled paths conflict or are unreadable', () => {
            const conflict = resolveRepairPreviewCandidate(candidate('edge', vertical), {
                currentProvenance: provenance(),
                tessellation: tessellation(
                    [],
                    [edgeRow(1, 1, vertical, path), edgeRow(1, 2, vertical, [0.075, -0.025, 0, 9, 9, 9, 0.075, -0.025, 5])]
                )
            });
            expect(conflict).toMatchObject({ status: 'ambiguous', reason: 'conflicting-edge-paths' });
            const missing = resolveRepairPreviewCandidate(candidate('edge', vertical), {
                currentProvenance: provenance(),
                tessellation: tessellation([], [edgeRow(1, 1, vertical, path), edgeRow(1, 2, vertical, [0.075, -0.025, NaN])])
            });
            expect(missing).toMatchObject({ status: 'ambiguous', reason: 'missing-edge-sampled-path' });
        });

        it('supports inverted edge endpoints, tiny drift and occurrence attribution from face rows', () => {
            const inverted = edge([0.075, -0.025, 5], [0.075, -0.025, 0]);
            const tess: RepairPreviewTessellation = {
                faces: [faceRow(1, 1, face([0, 0, 1], { area: 0.25 }), 'body-1', 'inst-a')],
                edges: [edgeRow(1, 2, inverted, path)]
            };
            expect(
                resolveRepairPreviewCandidate(candidate('edge', vertical, { sourceOccurrenceId: 'inst-a' }), {
                    currentProvenance: provenance(),
                    tessellation: tess
                })
            ).toMatchObject({ status: 'unique', target: { solidId: 1, edgeId: 2, occurrenceId: 'inst-a' } });
            expectUnavailable(
                resolveRepairPreviewCandidate(candidate('edge', vertical, { sourceOccurrenceId: 'inst-b' }), {
                    currentProvenance: provenance(),
                    tessellation: tess
                }),
                'no-matching-row'
            );
            const drifted = edge([0.075 + 5e-7, -0.025, 0], [0.075, -0.025, 5 + 3e-6]);
            expect(
                resolveRepairPreviewCandidate(candidate('edge', drifted), {
                    currentProvenance: provenance(),
                    tessellation: tessellation([], [edgeRow(1, 2, vertical, path)])
                }).status
            ).toBe('unique');
            const far = edge([0.075 + 1e-4, -0.025, 0], [0.075, -0.025, 5]);
            expectUnavailable(
                resolveRepairPreviewCandidate(candidate('edge', far), {
                    currentProvenance: provenance(),
                    tessellation: tessellation([], [edgeRow(1, 2, vertical, path)])
                }),
                'no-matching-row'
            );
        });

        it('reports multiple occurrences distinctly from multiple solids', () => {
            const tess = tessellation(
                [
                    faceRow(1, 1, face([0, 0, 1], { area: 0.25 }), 'body-1', 'inst-a'),
                    faceRow(2, 1, face([0, 0, 1], { area: 0.25 }), 'body-1', 'inst-b')
                ],
                [edgeRow(1, 1, vertical, path), edgeRow(2, 1, vertical, path)]
            );
            const ambiguous = resolveRepairPreviewCandidate(candidate('edge', vertical, { sourceBodyId: undefined }), {
                currentProvenance: provenance(),
                tessellation: tess
            });
            expect(ambiguous).toMatchObject({ status: 'ambiguous', reason: 'multiple-occurrences' });
            const scoped = resolveRepairPreviewCandidate(
                candidate('edge', vertical, { sourceBodyId: undefined, sourceOccurrenceId: 'inst-b' }),
                { currentProvenance: provenance(), tessellation: tess }
            );
            expect(scoped).toMatchObject({ status: 'unique', target: { solidId: 2, edgeId: 1, occurrenceId: 'inst-b' } });
        });

        it('honors hidden/section hooks for edges and handles legacy edge rows', () => {
            const tess = tessellation([], [edgeRow(1, 1, vertical, path)]);
            expectUnavailable(
                resolveRepairPreviewCandidate(candidate('edge', vertical), {
                    currentProvenance: provenance(),
                    tessellation: tess,
                    hiddenSolidIds: new Set([1])
                }),
                'target-hidden'
            );
            expectUnavailable(
                resolveRepairPreviewCandidate(candidate('edge', vertical), {
                    currentProvenance: provenance(),
                    tessellation: tess,
                    visibility: { isSectionClipped: () => true }
                }),
                'target-section-clipped'
            );
            expectUnavailable(
                resolveRepairPreviewCandidate(candidate('edge', vertical), {
                    currentProvenance: provenance(),
                    tessellation: tessellation([], [edgeRow(1, 1, undefined, path)])
                }),
                'legacy-tessellation'
            );
        });
    });
});
