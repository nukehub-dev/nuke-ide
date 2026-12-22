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
import type { DatumPlane as DocumentDatum, NukeCadDocument } from '../../../common/cad-document';
import type { EdgeFingerprint, FaceFingerprint, TopologyRef } from '../../../common/topology-refs';
import {
    DIMENSION_ANCHOR_TRANSFORMED_REASON,
    FILLET_CONSUMED_EDGE_REASON,
    FILLET_FINAL_MESH_REASON,
    PAD_NON_BLIND_REASON,
    POCKET_THROUGH_ALL_REASON,
    POCKET_UP_TO_REASON,
    resolveFilletAnchor,
    resolvePadAnchor,
    resolvePocketAnchor,
    resolveSketchPlaneFrame,
    sketchRepresentativeProfileCenter,
    dimensionHandleDescriptorFromAnchor,
    type DimensionHandlePresentation,
    type FilletSourceEdgeRow
} from './dimension-anchors';
import {
    DIMENSION_HANDLE_BEHIND_CAMERA_REASON,
    DIMENSION_HANDLE_EXPLODED_REASON,
    DIMENSION_HANDLE_SECTION_CLIPPED_REASON
} from './dimension-handle';
import { padDraft } from './pad-draft';
import { filletDraft, pocketDraft } from './feature-editor-drafts';

function rectPrimitives(x0 = 0, y0 = 0, x1 = 4, y1 = 2, construction = false): Record<string, unknown>[] {
    return [
        { id: 'p1', type: 'point', x: x0, y: y0, construction },
        { id: 'p2', type: 'point', x: x1, y: y0, construction },
        { id: 'p3', type: 'point', x: x1, y: y1, construction },
        { id: 'p4', type: 'point', x: x0, y: y1, construction },
        { id: 'l1', type: 'line', p1_id: 'p1', p2_id: 'p2', construction },
        { id: 'l2', type: 'line', p1_id: 'p2', p2_id: 'p3', construction },
        { id: 'l3', type: 'line', p1_id: 'p3', p2_id: 'p4', construction },
        { id: 'l4', type: 'line', p1_id: 'p4', p2_id: 'p1', construction }
    ];
}

function circlePrimitives(x = 0, y = 0, radius = 2, construction = false): Record<string, unknown>[] {
    return [
        { id: 'c', type: 'point', x, y, construction },
        { id: 'circ', type: 'circle', c_id: 'c', radius, construction }
    ];
}

function makeDocument(datum: DocumentDatum, primitives: Record<string, unknown>[] = rectPrimitives()): NukeCadDocument {
    return {
        version: 3,
        name: 'Handle test',
        parameters: {},
        datums: [datum],
        sketches: [{ id: 's1', name: 'Sketch 1', datumId: datum.id, primitives, constraints: [] }],
        curves: [],
        bodies: [{ id: 'body-1', name: 'Body 1' }],
        features: []
    };
}

function faceDatum(normal: [number, number, number], center: [number, number, number] = [0, 0, 0], offset = 0): DocumentDatum {
    const fingerprint: FaceFingerprint = {
        surfaceType: 'plane',
        area: 20,
        center,
        normal
    };
    return {
        id: 'd0',
        kind: 'face',
        name: 'Face',
        offset,
        reference: { featureId: 'base', kind: 'face', fingerprint }
    };
}

function lineFingerprint(start: [number, number, number], end: [number, number, number], length = 4): EdgeFingerprint {
    return { curveType: 'line', length, start, end };
}

function edgeRef(fingerprint: EdgeFingerprint): TopologyRef {
    return { featureId: 'base', kind: 'edge', fingerprint };
}

function edgeRow(
    edgeId: number,
    solidId: number,
    fingerprint: EdgeFingerprint,
    points: number[],
    bodyId?: string,
    instanceId?: string
): FilletSourceEdgeRow {
    return {
        edgeId,
        solidId,
        ...(bodyId !== undefined ? { bodyId } : {}),
        ...(instanceId !== undefined ? { instanceId } : {}),
        fingerprint,
        positions: new Float32Array(points),
        pointCount: points.length / 3
    };
}

const presentation = (): DimensionHandlePresentation => ({
    editorToken: 'editor-1',
    documentEpoch: 2,
    revision: 3,
    geometryGeneration: 4,
    text: '3',
    callbacks: { applyUpdate: () => undefined },
    unitLabel: 'mm',
    decimals: 2
});

describe('dimension anchors', () => {
    describe('sketch plane and profile center', () => {
        it('resolves XY, YZ, XZ, offset, face, threePoint and midplane frames', () => {
            const xy = makeDocument({ id: 'd0', kind: 'XY', name: 'XY' });
            expect(resolveSketchPlaneFrame(xy, 's1')).toMatchObject({
                ok: true,
                plane: {
                    origin: { x: 0, y: 0, z: 0 },
                    normal: { x: 0, y: 0, z: 1 },
                    xAxis: { x: 1, y: 0, z: 0 },
                    yAxis: { x: 0, y: 1, z: 0 }
                }
            });
            const yz = makeDocument({ id: 'd0', kind: 'YZ', name: 'YZ' });
            expect(resolveSketchPlaneFrame(yz, 's1')).toMatchObject({
                ok: true,
                plane: { normal: { x: 1, y: 0, z: 0 }, xAxis: { x: 0, y: 1, z: 0 }, yAxis: { x: 0, y: 0, z: 1 } }
            });
            const xz = makeDocument({ id: 'd0', kind: 'XZ', name: 'XZ' });
            expect(resolveSketchPlaneFrame(xz, 's1')).toMatchObject({
                ok: true,
                plane: { normal: { x: 0, y: -1, z: 0 }, xAxis: { x: 1, y: 0, z: 0 }, yAxis: { x: 0, y: 0, z: 1 } }
            });
            const offset = makeDocument({ id: 'd0', kind: 'offset', name: 'Offset', offset: 2.5 });
            expect(resolveSketchPlaneFrame(offset, 's1')).toMatchObject({
                ok: true,
                plane: { origin: { x: 0, y: 0, z: 2.5 }, normal: { x: 0, y: 0, z: 1 } }
            });
            const face = makeDocument(faceDatum([0, 0, 1], [1, 2, 3], 1));
            expect(resolveSketchPlaneFrame(face, 's1')).toMatchObject({
                ok: true,
                plane: { origin: { x: 1, y: 2, z: 4 }, normal: { x: 0, y: 0, z: 1 }, xAxis: { x: 1, y: 0, z: 0 } }
            });
            const three = makeDocument({
                id: 'd0',
                kind: 'threePoint',
                name: 'Three',
                points: [
                    [0, 0, 0],
                    [1, 0, 0],
                    [0, 1, 1]
                ]
            });
            const threeFrame = resolveSketchPlaneFrame(three, 's1');
            expect(threeFrame.ok).toBe(true);
            if (threeFrame.ok) {
                expect(threeFrame.plane.origin).toEqual({ x: 0, y: 0, z: 0 });
                expect(threeFrame.plane.normal.x).toBeCloseTo(0, 10);
                expect(threeFrame.plane.normal.y).toBeCloseTo(-Math.SQRT1_2, 10);
                expect(threeFrame.plane.normal.z).toBeCloseTo(Math.SQRT1_2, 10);
                expect(threeFrame.plane.xAxis).toEqual({ x: 1, y: 0, z: 0 });
            }
            // Tilted three-point datum: the in-plane X axis follows p1 -> p2
            // (backend `_three_point_frame`), not the deterministic world-Z rule.
            const tilted = makeDocument({
                id: 'd0',
                kind: 'threePoint',
                name: 'Tilted',
                points: [
                    [0, 0, 0],
                    [1, 2, 3],
                    [0, 1, 2]
                ]
            });
            const tiltedFrame = resolveSketchPlaneFrame(tilted, 's1');
            expect(tiltedFrame.ok).toBe(true);
            if (tiltedFrame.ok) {
                const abNorm = Math.sqrt(14);
                const normalNorm = Math.sqrt(6);
                expect(tiltedFrame.plane.xAxis.x).toBeCloseTo(1 / abNorm, 10);
                expect(tiltedFrame.plane.xAxis.y).toBeCloseTo(2 / abNorm, 10);
                expect(tiltedFrame.plane.xAxis.z).toBeCloseTo(3 / abNorm, 10);
                expect(tiltedFrame.plane.normal.x).toBeCloseTo(1 / normalNorm, 10);
                expect(tiltedFrame.plane.normal.y).toBeCloseTo(-2 / normalNorm, 10);
                expect(tiltedFrame.plane.normal.z).toBeCloseTo(1 / normalNorm, 10);
                // y = normal x xAxis
                expect(tiltedFrame.plane.yAxis.x).toBeCloseTo((-2 * 3 - 1 * 2) / (normalNorm * abNorm), 10);
                expect(tiltedFrame.plane.yAxis.y).toBeCloseTo((1 * 1 - 1 * 3) / (normalNorm * abNorm), 10);
                expect(tiltedFrame.plane.yAxis.z).toBeCloseTo((1 * 2 - -2 * 1) / (normalNorm * abNorm), 10);
            }
            const firstFace: TopologyRef = {
                featureId: 'base',
                kind: 'face',
                fingerprint: { surfaceType: 'plane', area: 4, center: [0, 0, 0], normal: [0, 0, 1] }
            };
            const secondFace: TopologyRef = {
                featureId: 'base',
                kind: 'face',
                fingerprint: { surfaceType: 'plane', area: 4, center: [0, 0, 4], normal: [0, 0, 1] }
            };
            const midplane = makeDocument({ id: 'd0', kind: 'midplane', name: 'Mid', faces: [firstFace, secondFace] });
            expect(resolveSketchPlaneFrame(midplane, 's1')).toMatchObject({
                ok: true,
                plane: { origin: { x: 0, y: 0, z: 2 }, normal: { x: 0, y: 0, z: 1 } }
            });
        });

        it('declines unresolved or invalid datum/sketch states', () => {
            const xy = makeDocument({ id: 'd0', kind: 'XY', name: 'XY' });
            expect(resolveSketchPlaneFrame(xy, undefined)).toMatchObject({ ok: false });
            expect(resolveSketchPlaneFrame(xy, 'missing')).toMatchObject({ ok: false });
            const missingDatum: NukeCadDocument = { ...xy, sketches: [{ ...xy.sketches[0], datumId: 'missing' }] };
            expect(resolveSketchPlaneFrame(missingDatum, 's1')).toMatchObject({ ok: false });
            const lineDatum = makeDocument({
                id: 'd0',
                kind: 'line2Point',
                name: 'Line',
                points: [
                    [0, 0, 0],
                    [1, 0, 0]
                ]
            });
            expect(resolveSketchPlaneFrame(lineDatum, 's1')).toMatchObject({ ok: false, reason: expect.stringContaining('line') });
            const brokenFace = makeDocument({ id: 'd0', kind: 'face', name: 'Face' });
            expect(resolveSketchPlaneFrame(brokenFace, 's1')).toMatchObject({ ok: false });
            const curvedFace = makeDocument({
                id: 'd0',
                kind: 'face',
                name: 'Curved',
                reference: {
                    featureId: 'base',
                    kind: 'face',
                    fingerprint: { surfaceType: 'cylinder', area: 10, center: [0, 0, 0], normal: [0, 0, 1] }
                }
            });
            expect(resolveSketchPlaneFrame(curvedFace, 's1')).toMatchObject({ ok: false });
            const collinear = makeDocument({
                id: 'd0',
                kind: 'threePoint',
                name: 'Three',
                points: [
                    [0, 0, 0],
                    [1, 0, 0],
                    [2, 0, 0]
                ]
            });
            expect(resolveSketchPlaneFrame(collinear, 's1')).toMatchObject({ ok: false });
            const badOffset = makeDocument({ id: 'd0', kind: 'offset', name: 'Offset', offset: Number.NaN });
            expect(resolveSketchPlaneFrame(badOffset, 's1')).toMatchObject({ ok: false });
        });

        it('computes a deterministic representative profile center from non-construction geometry', () => {
            const sketch = { id: 's1', name: 'Sketch', datumId: 'd0', primitives: rectPrimitives(10, 20, 14, 24), constraints: [] };
            expect(sketchRepresentativeProfileCenter(sketch)).toEqual({ ok: true, center: { x: 12, y: 22 } });
            const circle = { id: 's1', name: 'Sketch', datumId: 'd0', primitives: circlePrimitives(3, -2, 5), constraints: [] };
            expect(sketchRepresentativeProfileCenter(circle)).toEqual({ ok: true, center: { x: 3, y: -2 } });
            const camel = {
                id: 's1',
                name: 'Sketch',
                datumId: 'd0',
                primitives: [
                    { id: 'p1', type: 'point', x: 0, y: 0 },
                    { id: 'p2', type: 'point', x: 2, y: 0 },
                    { id: 'p3', type: 'point', x: 2, y: 4 },
                    { id: 'p4', type: 'point', x: 0, y: 4 },
                    { id: 'l1', type: 'line', p1Id: 'p1', p2Id: 'p2' },
                    { id: 'l2', type: 'line', p1Id: 'p2', p2Id: 'p3' },
                    { id: 'l3', type: 'line', p1Id: 'p3', p2Id: 'p4' },
                    { id: 'l4', type: 'line', p1Id: 'p4', p2Id: 'p1' }
                ],
                constraints: []
            };
            expect(sketchRepresentativeProfileCenter(camel)).toEqual({ ok: true, center: { x: 1, y: 2 } });
            expect(
                sketchRepresentativeProfileCenter({
                    id: 's1',
                    name: 'Sketch',
                    datumId: 'd0',
                    primitives: rectPrimitives(0, 0, 4, 2, true),
                    constraints: []
                })
            ).toMatchObject({ ok: false });
            expect(
                sketchRepresentativeProfileCenter({
                    id: 's1',
                    name: 'Sketch',
                    datumId: 'd0',
                    primitives: [{ id: 'p', type: 'point', x: 1, y: 2 }],
                    constraints: []
                })
            ).toMatchObject({ ok: false });
        });
    });

    describe('Pad anchors', () => {
        it('anchors at the profile center and follows the sketch normal or an explicit aligned positive axis', () => {
            const xy = makeDocument({ id: 'd0', kind: 'XY', name: 'XY' });
            const normal = resolvePadAnchor({
                document: xy,
                sketchId: 's1',
                draft: padDraft({ length: 3, end: 'blind', angle: -2.5 })
            });
            expect(normal).toMatchObject({
                ok: true,
                fieldKind: 'padLength',
                anchor: { x: 2, y: 1, z: 0 },
                direction: { x: 0, y: 0, z: 1 },
                value: 3,
                scaling: 'total',
                label: 'Length',
                details: { axisSource: 'sketch-normal', profileCenterLocal: { x: 2, y: 1 } }
            });
            const explicitZ = resolvePadAnchor({
                document: xy,
                sketchId: 's1',
                draft: padDraft({ length: 3, axis: 'z', end: 'blind' })
            });
            expect(explicitZ).toMatchObject({
                ok: true,
                direction: { x: 0, y: 0, z: 1 },
                details: { axisSource: 'explicit-positive-axis' }
            });
            const misaligned = resolvePadAnchor({
                document: xy,
                sketchId: 's1',
                draft: padDraft({ length: 3, axis: 'x', end: 'blind' })
            });
            expect(misaligned).toMatchObject({ ok: false, unavailableReason: expect.stringContaining('not aligned') });

            const yz = makeDocument({ id: 'd0', kind: 'YZ', name: 'YZ' });
            expect(resolvePadAnchor({ document: yz, sketchId: 's1', draft: padDraft({ length: 2, end: 'blind' }) })).toMatchObject({
                ok: true,
                direction: { x: 1, y: 0, z: 0 }
            });
            expect(
                resolvePadAnchor({ document: yz, sketchId: 's1', draft: padDraft({ length: 2, axis: 'x', end: 'blind' }) })
            ).toMatchObject({ ok: true, direction: { x: 1, y: 0, z: 0 } });

            const xz = makeDocument({ id: 'd0', kind: 'XZ', name: 'XZ' });
            expect(resolvePadAnchor({ document: xz, sketchId: 's1', draft: padDraft({ length: 2, end: 'blind' }) })).toMatchObject({
                ok: true,
                direction: { x: 0, y: -1, z: 0 }
            });
            expect(
                resolvePadAnchor({ document: xz, sketchId: 's1', draft: padDraft({ length: 2, axis: 'y', end: 'blind' }) })
            ).toMatchObject({ ok: true, direction: { x: 0, y: 1, z: 0 } });
        });

        it('uses an arbitrary resolved datum normal without guessing global Z', () => {
            const three = makeDocument({
                id: 'd0',
                kind: 'threePoint',
                name: 'Three',
                points: [
                    [0, 0, 0],
                    [1, 0, 0],
                    [0, 1, 1]
                ]
            });
            const resolved = resolvePadAnchor({
                document: three,
                sketchId: 's1',
                draft: padDraft({ length: 2, end: 'blind' })
            });
            expect(resolved.ok).toBe(true);
            if (resolved.ok) {
                expect(resolved.direction.x).toBeCloseTo(0, 10);
                expect(resolved.direction.y).toBeCloseTo(-Math.SQRT1_2, 10);
                expect(resolved.direction.z).toBeCloseTo(Math.SQRT1_2, 10);
                expect(resolved.anchor.x).toBeCloseTo(2, 10);
                expect(resolved.anchor.y).toBeCloseTo(Math.SQRT1_2, 10);
                expect(resolved.anchor.z).toBeCloseTo(Math.SQRT1_2, 10);
            }
            const explicit = resolvePadAnchor({
                document: three,
                sketchId: 's1',
                draft: padDraft({ length: 2, axis: 'z', end: 'blind' })
            });
            expect(explicit).toMatchObject({ ok: false, unavailableReason: expect.stringContaining('not aligned') });
        });

        it('maps symmetric/two-sided flags to total-length split scaling', () => {
            const xy = makeDocument({ id: 'd0', kind: 'XY', name: 'XY' });
            expect(resolvePadAnchor({ document: xy, sketchId: 's1', draft: padDraft({ length: 6, symmetric: true }) })).toMatchObject({
                ok: true,
                scaling: 'symmetric',
                value: 6
            });
            expect(resolvePadAnchor({ document: xy, sketchId: 's1', draft: padDraft({ length: 6, twoSided: true }) })).toMatchObject({
                ok: true,
                scaling: 'two-sided',
                value: 6
            });
            expect(
                resolvePadAnchor({ document: xy, sketchId: 's1', draft: padDraft({ length: 6, symmetric: true, twoSided: true }) })
            ).toMatchObject({ ok: true, scaling: 'symmetric', value: 6 });
        });

        it('declines non-blind ends, invalid drafts, transformed instances and missing geometry', () => {
            const xy = makeDocument({ id: 'd0', kind: 'XY', name: 'XY' });
            for (const end of ['throughAll', 'upToFirst', 'upToLast', 'upToFace'] as const) {
                const draft = {
                    ...padDraft({ length: 3, end }),
                    ...(end === 'upToFace' ? { upToFace: edgeRef(lineFingerprint([0, 0, 0], [1, 0, 0])) } : {})
                };
                const result = resolvePadAnchor({ document: xy, sketchId: 's1', draft });
                expect(result).toMatchObject({ ok: false, unavailableReason: PAD_NON_BLIND_REASON });
            }
            expect(
                resolvePadAnchor({ document: xy, sketchId: 's1', draft: padDraft({ length: 3 }), instance: { transformed: true } })
            ).toMatchObject({ ok: false, unavailableReason: DIMENSION_ANCHOR_TRANSFORMED_REASON });
            expect(resolvePadAnchor({ document: xy, sketchId: 's1', draft: { ...padDraft(), length: '' } })).toMatchObject({ ok: false });
            expect(resolvePadAnchor({ document: xy, sketchId: undefined, draft: padDraft() })).toMatchObject({ ok: false });
            const empty = makeDocument({ id: 'd0', kind: 'XY', name: 'XY' }, []);
            expect(resolvePadAnchor({ document: empty, sketchId: 's1', draft: padDraft() })).toMatchObject({ ok: false });
            const constructionOnly = makeDocument({ id: 'd0', kind: 'XY', name: 'XY' }, rectPrimitives(0, 0, 4, 2, true));
            expect(resolvePadAnchor({ document: constructionOnly, sketchId: 's1', draft: padDraft() })).toMatchObject({ ok: false });
        });
    });

    describe('Pocket anchors', () => {
        it('uses the explicit positive cutter axis and never reverses based on the feature name or face normal', () => {
            const xy = makeDocument({ id: 'd0', kind: 'XY', name: 'XY' });
            const result = resolvePocketAnchor({
                document: xy,
                sketchId: 's1',
                draft: pocketDraft({ length: 5, axis: 'z', end: 'blind', angle: 12 })
            });
            expect(result).toMatchObject({
                ok: true,
                fieldKind: 'pocketDepth',
                anchor: { x: 2, y: 1, z: 0 },
                direction: { x: 0, y: 0, z: 1 },
                value: 5,
                scaling: 'total',
                label: 'Depth',
                details: { axisSource: 'pocket-explicit-positive-axis' }
            });
            const misaligned = resolvePocketAnchor({
                document: xy,
                sketchId: 's1',
                draft: pocketDraft({ length: 5, axis: 'x', end: 'blind' })
            });
            expect(misaligned).toMatchObject({ ok: false, unavailableReason: expect.stringContaining('not aligned') });

            // A face whose outward normal points -Z: Pad normal follows -Z,
            // while Pocket's explicit +Z cutter stays positive.
            const face = makeDocument(faceDatum([0, 0, -1]));
            expect(resolvePadAnchor({ document: face, sketchId: 's1', draft: padDraft({ length: 2 }) })).toMatchObject({
                ok: true,
                direction: { x: 0, y: 0, z: -1 }
            });
            expect(resolvePocketAnchor({ document: face, sketchId: 's1', draft: pocketDraft({ length: 2, axis: 'z' }) })).toMatchObject({
                ok: true,
                direction: { x: 0, y: 0, z: 1 }
            });
        });

        it('declines Through All, up-to, invalid, transformed and missing-sketch cases', () => {
            const xy = makeDocument({ id: 'd0', kind: 'XY', name: 'XY' });
            expect(
                resolvePocketAnchor({ document: xy, sketchId: 's1', draft: pocketDraft({ axis: 'z', end: 'throughAll' }) })
            ).toMatchObject({ ok: false, unavailableReason: POCKET_THROUGH_ALL_REASON });
            for (const end of ['upToFirst', 'upToLast', 'upToFace'] as const) {
                const draft = {
                    ...pocketDraft({ axis: 'z', end }),
                    ...(end === 'upToFace' ? { upToFace: edgeRef(lineFingerprint([0, 0, 0], [1, 0, 0])) } : {})
                };
                expect(resolvePocketAnchor({ document: xy, sketchId: 's1', draft })).toMatchObject({
                    ok: false,
                    unavailableReason: POCKET_UP_TO_REASON
                });
            }
            expect(
                resolvePocketAnchor({ document: xy, sketchId: 's1', draft: pocketDraft({ axis: 'z' }), instance: { transformed: true } })
            ).toMatchObject({ ok: false, unavailableReason: DIMENSION_ANCHOR_TRANSFORMED_REASON });
            expect(resolvePocketAnchor({ document: xy, sketchId: 'missing', draft: pocketDraft() })).toMatchObject({ ok: false });
            expect(resolvePocketAnchor({ document: xy, sketchId: 's1', draft: { ...pocketDraft(), length: '-2' } })).toMatchObject({
                ok: false
            });
        });
    });

    describe('Fillet anchors', () => {
        const line = lineFingerprint([0, 0, 0], [4, 0, 0], 4);
        const rows: FilletSourceEdgeRow[] = [edgeRow(1, 1, line, [0, 0, 0, 4, 0, 0], 'body-1')];

        it('anchors at the edge midpoint with a stable local perpendicular and radius value', () => {
            const draft = filletDraft({ edges: [edgeRef(line)], radius: 2 });
            const result = resolveFilletAnchor({
                draft,
                bodyId: 'body-1',
                source: { kind: 'pre-feature', edges: rows }
            });
            expect(result.ok).toBe(true);
            if (result.ok) {
                expect(result.fieldKind).toBe('filletRadius');
                expect(result.anchor).toEqual({ x: 2, y: 0, z: 0 });
                expect(result.value).toBe(2);
                expect(result.scaling).toBe('total');
                expect(result.details?.edgeTangent).toEqual({ x: 1, y: 0, z: 0 });
                expect(result.direction.x).toBeCloseTo(0, 8);
                expect(result.direction.y).toBeCloseTo(1, 8);
                expect(result.direction.z).toBeCloseTo(0, 8);
                expect(result.details?.directionSource).toBe('local-perpendicular');
                expect(result.details?.resolvedEdgeCount).toBe(1);
            }
        });

        it('uses the fingerprint center for a circular edge and allows reversed endpoints/duplicate traversal', () => {
            const circleFp: EdgeFingerprint = {
                curveType: 'circle',
                length: Math.PI,
                start: [2, 0, 0],
                end: [0, 2, 0],
                center: [0, 0, 0]
            };
            const arcPoints = [2, 0, 0, 1.41421356237, 1.41421356237, 0, 0, 2, 0];
            const reversedArcPoints = [0, 2, 0, 1.41421356237, 1.41421356237, 0, 2, 0, 0];
            const reversedFp: EdgeFingerprint = {
                ...circleFp,
                start: circleFp.end,
                end: circleFp.start
            };
            const draft = filletDraft({ edges: [edgeRef(circleFp)], radius: 0.5 });
            const result = resolveFilletAnchor({
                draft,
                source: {
                    kind: 'pre-feature',
                    edges: [edgeRow(7, 1, reversedFp, reversedArcPoints, 'body-1'), edgeRow(3, 1, circleFp, arcPoints, 'body-1')]
                }
            });
            expect(result.ok).toBe(true);
            if (result.ok) {
                expect(result.anchor.x).toBeCloseTo(1.41421356237, 4);
                expect(result.anchor.y).toBeCloseTo(1.41421356237, 4);
                expect(result.anchor.z).toBeCloseTo(0, 6);
                expect(result.details?.directionSource).toBe('edge-center');
                const tangent = result.details?.edgeTangent;
                expect(tangent).toBeDefined();
                const radial = { x: -result.anchor.x, y: -result.anchor.y, z: -result.anchor.z };
                // The handle direction is perpendicular to the selected edge
                // and points toward the edge's fingerprint center.
                expect(result.direction.x * tangent!.x + result.direction.y * tangent!.y + result.direction.z * tangent!.z).toBeCloseTo(
                    0,
                    5
                );
                expect(result.direction.x * radial.x + result.direction.y * radial.y + result.direction.z * radial.z).toBeGreaterThan(0);
                expect(result.direction.z).toBeCloseTo(0, 6);
            }
        });

        it('validates all selected edges while anchoring at the first and sharing one radius value', () => {
            const second = lineFingerprint([0, 2, 0], [4, 2, 0], 4);
            const draft = filletDraft({
                edges: [edgeRef(line), edgeRef(second)],
                radius: 1.25
            });
            const result = resolveFilletAnchor({
                draft,
                bodyId: 'body-1',
                source: {
                    kind: 'pre-feature',
                    edges: [edgeRow(1, 1, line, [0, 0, 0, 4, 0, 0], 'body-1'), edgeRow(2, 1, second, [0, 2, 0, 4, 2, 0], 'body-1')]
                }
            });
            expect(result).toMatchObject({
                ok: true,
                anchor: { x: 2, y: 0, z: 0 },
                value: 1.25,
                scaling: 'total',
                details: { resolvedEdgeCount: 2 }
            });
        });

        it('declines final fillet meshes and explains the edit consumed-edge fallback', () => {
            const draft = filletDraft({ edges: [edgeRef(line)], radius: 2 });
            expect(resolveFilletAnchor({ draft, source: { kind: 'final' } })).toMatchObject({
                ok: false,
                unavailableReason: FILLET_FINAL_MESH_REASON
            });
            expect(
                resolveFilletAnchor({
                    draft,
                    isEdit: true,
                    source: { kind: 'unavailable' }
                })
            ).toMatchObject({ ok: false, unavailableReason: FILLET_CONSUMED_EDGE_REASON });
            expect(
                resolveFilletAnchor({
                    draft,
                    isEdit: false,
                    source: { kind: 'unavailable', reason: 'No source mesh.' }
                })
            ).toMatchObject({ ok: false, unavailableReason: 'No source mesh.' });
            expect(
                resolveFilletAnchor({
                    draft,
                    isEdit: true,
                    bodyId: 'body-1',
                    source: {
                        kind: 'pre-feature',
                        edges: [edgeRow(1, 1, lineFingerprint([9, 9, 0], [13, 9, 0]), [9, 9, 0, 13, 9, 0], 'body-1')]
                    }
                })
            ).toMatchObject({ ok: false, unavailableReason: FILLET_CONSUMED_EDGE_REASON });
        });

        it('declines missing/ambiguous occurrences, invalid refs, degenerate tangents and transformed instances', () => {
            const draft = filletDraft({ edges: [edgeRef(line)], radius: 2 });
            expect(resolveFilletAnchor({ draft, isEdit: false, source: { kind: 'pre-feature', edges: [] } })).toMatchObject({ ok: false });
            expect(
                resolveFilletAnchor({
                    draft: filletDraft({
                        edges: [{ featureId: 'base', kind: 'face', fingerprint: { surfaceType: 'plane', area: 1, center: [0, 0, 0] } }],
                        radius: 1
                    }),
                    source: { kind: 'pre-feature', edges: rows }
                })
            ).toMatchObject({ ok: false, unavailableReason: expect.stringContaining('invalid') });
            expect(
                resolveFilletAnchor({
                    draft,
                    source: {
                        kind: 'pre-feature',
                        edges: [
                            edgeRow(1, 1, line, [0, 0, 0, 4, 0, 0], 'body-1', 'inst-a'),
                            edgeRow(2, 2, line, [0, 0, 0, 4, 0, 0], 'body-1', 'inst-b')
                        ]
                    }
                })
            ).toMatchObject({ ok: false, unavailableReason: expect.stringContaining('ambiguous across assembly occurrences') });
            expect(
                resolveFilletAnchor({
                    draft,
                    occurrenceId: 'inst-b',
                    source: {
                        kind: 'pre-feature',
                        edges: [
                            edgeRow(1, 1, line, [0, 0, 0, 4, 0, 0], 'body-1', 'inst-a'),
                            edgeRow(2, 2, line, [0, 0, 0, 4, 0, 0], 'body-1', 'inst-b')
                        ]
                    }
                })
            ).toMatchObject({ ok: true });
            expect(
                resolveFilletAnchor({
                    draft,
                    source: {
                        kind: 'pre-feature',
                        edges: [edgeRow(1, 1, line, [0, 0, 0, 4, 0, 0], 'body-1'), edgeRow(2, 2, line, [0, 0, 0, 4, 0, 0], 'body-1')]
                    }
                })
            ).toMatchObject({ ok: false, unavailableReason: expect.stringContaining('ambiguous across multiple solids') });
            expect(
                resolveFilletAnchor({
                    draft,
                    source: {
                        kind: 'pre-feature',
                        edges: [edgeRow(1, 1, line, [0, 0, 0, 4, 0, 0], 'body-1'), edgeRow(2, 1, line, [0, 0, 0, 9, 0, 0], 'body-1')]
                    }
                })
            ).toMatchObject({ ok: false, unavailableReason: expect.stringContaining('conflicting') });
            expect(
                resolveFilletAnchor({
                    draft,
                    source: {
                        kind: 'pre-feature',
                        edges: [edgeRow(1, 1, lineFingerprint([0, 0, 0], [0, 0, 0], 0), [0, 0, 0, 0, 0, 0], 'body-1')]
                    }
                })
            ).toMatchObject({ ok: false });
            expect(
                resolveFilletAnchor({
                    draft,
                    bodyId: 'body-1',
                    source: { kind: 'pre-feature', edges: [edgeRow(1, 1, line, [0, 0, 0, 4, 0, 0])] }
                })
            ).toMatchObject({ ok: false, unavailableReason: expect.stringContaining('no body attribution') });
            expect(
                resolveFilletAnchor({
                    draft,
                    occurrenceId: 'inst-a',
                    source: { kind: 'pre-feature', edges: [edgeRow(1, 1, line, [0, 0, 0, 4, 0, 0], 'body-1')] }
                })
            ).toMatchObject({ ok: false, unavailableReason: expect.stringContaining('no occurrence attribution') });
            expect(
                resolveFilletAnchor({
                    draft: filletDraft({ edges: [edgeRef(line)], radius: 2 }),
                    instance: { transformed: true },
                    source: { kind: 'pre-feature', edges: rows }
                })
            ).toMatchObject({ ok: false, unavailableReason: DIMENSION_ANCHOR_TRANSFORMED_REASON });
            expect(
                resolveFilletAnchor({ draft: filletDraft({ edges: [], radius: 2 }), source: { kind: 'pre-feature', edges: rows } })
            ).toMatchObject({ ok: false });
            expect(
                resolveFilletAnchor({
                    draft: filletDraft({ edges: [edgeRef(line)], radius: 0 }),
                    source: { kind: 'pre-feature', edges: rows }
                })
            ).toMatchObject({ ok: false });
        });
    });

    describe('descriptor creation from anchors', () => {
        it('passes source scope through and incorporates view availability', () => {
            const xy = makeDocument({ id: 'd0', kind: 'XY', name: 'XY' });
            const resolution = resolvePadAnchor({
                document: xy,
                sketchId: 's1',
                draft: padDraft({ length: 3, symmetric: true, angle: -3 })
            });
            const descriptor = dimensionHandleDescriptorFromAnchor(resolution, presentation());
            expect(descriptor).toMatchObject({
                valid: true,
                editorToken: 'editor-1',
                documentEpoch: 2,
                revision: 3,
                geometryGeneration: 4,
                fieldKind: 'padLength',
                scaling: 'symmetric',
                text: '3',
                anchor: { x: 2, y: 1, z: 0 },
                direction: { x: 0, y: 0, z: 1 },
                value: 3,
                unitLabel: 'mm',
                decimals: 2
            });
            const unavailable = dimensionHandleDescriptorFromAnchor(resolution, presentation(), {
                exploded: true
            });
            expect(unavailable).toMatchObject({
                valid: false,
                disabledReason: DIMENSION_HANDLE_EXPLODED_REASON,
                fieldKind: 'padLength',
                scaling: 'symmetric'
            });
            expect(dimensionHandleDescriptorFromAnchor(resolution, presentation(), { anchorClippedBySection: true })).toMatchObject({
                valid: false,
                disabledReason: DIMENSION_HANDLE_SECTION_CLIPPED_REASON
            });
            expect(dimensionHandleDescriptorFromAnchor(resolution, presentation(), { anchorBehindCamera: true })).toMatchObject({
                valid: false,
                disabledReason: DIMENSION_HANDLE_BEHIND_CAMERA_REASON
            });
            const failed = dimensionHandleDescriptorFromAnchor(
                { ok: false, fieldKind: 'pocketDepth', scaling: 'total', unavailableReason: POCKET_THROUGH_ALL_REASON },
                presentation()
            );
            expect(failed).toMatchObject({
                valid: false,
                fieldKind: 'pocketDepth',
                scaling: 'total',
                disabledReason: POCKET_THROUGH_ALL_REASON
            });
        });
    });
});
