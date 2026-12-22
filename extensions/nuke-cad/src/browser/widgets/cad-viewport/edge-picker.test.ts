// *****************************************************************************
// Copyright (C) 2024 NukeHub and others.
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

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as THREE from 'three';
import {
    appendDrawingDimensionTarget,
    buildEdgeLine,
    buildEdgeTopologyRef,
    cancelDrawingDimensionPick,
    drawingDimensionTargetsNeeded,
    getDrawingDimensionPickRequest,
    onDrawingDimensionEdgeHit,
    onDrawingDimensionPickRequest,
    pointerToNdc,
    publishDrawingDimensionEdgeHit,
    raycastEdge,
    raycastLine,
    requestDrawingDimensionPick,
    EdgeHighlighter,
    type DrawingDimensionPickRequest
} from './edge-picker';
import { createSectionHitFilter, isPointRetained, sectionClipFromState, type SectionClip } from './section-geometry';
import type { TopologyRef } from '../../../common/topology-refs';

function makeRect(x: number, y: number, width: number, height: number): DOMRect {
    return {
        x,
        y,
        width,
        height,
        top: y,
        left: x,
        right: x + width,
        bottom: y + height,
        toJSON: () => ({})
    } as DOMRect;
}

function edgeClip(): SectionClip {
    const clip = sectionClipFromState({ axis: 'z', flip: false, fraction: 0.5 }, { min: [-1, -1, -2], max: [1, 1, 2] });
    if (clip === undefined) {
        throw new Error('expected a clip');
    }
    return clip;
}

function edgeLineWithPoints(solidId: number, edgeId: number, points: number[]): THREE.Line {
    return buildEdgeLine(
        solidId,
        { edgeId, positions: new Float32Array(points), pointCount: points.length / 3 },
        new THREE.LineBasicMaterial()
    );
}

describe('edge-picker', () => {
    describe('pointerToNdc', () => {
        it('maps the top-left corner to (-1, 1)', () => {
            const rect = makeRect(0, 0, 200, 100);
            expect(pointerToNdc(0, 0, rect)).toEqual({ x: -1, y: 1 });
        });

        it('maps the center to (0, 0)', () => {
            const rect = makeRect(0, 0, 200, 100);
            expect(pointerToNdc(100, 50, rect)).toEqual({ x: 0, y: 0 });
        });
    });

    describe('buildEdgeTopologyRef', () => {
        it('returns undefined when the hit has no fingerprint', () => {
            const line = new THREE.Line();
            const hit = { solidId: 1, edgeId: 2, line };
            expect(buildEdgeTopologyRef('feature-1', hit as import('./edge-picker').EdgePickHit)).toBeUndefined();
        });

        it('builds a TopologyRef from an edge hit', () => {
            const line = new THREE.Line();
            const hit = {
                solidId: 1,
                edgeId: 2,
                line,
                fingerprint: {
                    curveType: 'line' as const,
                    length: 5,
                    start: [0, 0, 0] as [number, number, number],
                    end: [5, 0, 0] as [number, number, number]
                }
            };
            const ref = buildEdgeTopologyRef('feature-1', hit);
            expect(ref).toEqual({
                featureId: 'feature-1',
                kind: 'edge',
                fingerprint: hit.fingerprint
            });
        });

        it('resolves the body tip feature when bodyId is present', () => {
            const line = new THREE.Line();
            const hit = {
                solidId: 1,
                edgeId: 2,
                bodyId: 'body-a',
                line,
                fingerprint: {
                    curveType: 'line' as const,
                    length: 5,
                    start: [0, 0, 0] as [number, number, number],
                    end: [5, 0, 0] as [number, number, number]
                }
            };
            const ref = buildEdgeTopologyRef('fallback', hit, (bodyId) => (bodyId === 'body-a' ? 'body-tip' : undefined));
            expect(ref).toEqual({
                featureId: 'body-tip',
                kind: 'edge',
                fingerprint: hit.fingerprint
            });
        });

        it('falls back to the supplied feature id when body tip resolution fails', () => {
            const line = new THREE.Line();
            const hit = {
                solidId: 1,
                edgeId: 2,
                bodyId: 'body-a',
                line,
                fingerprint: {
                    curveType: 'line' as const,
                    length: 5,
                    start: [0, 0, 0] as [number, number, number],
                    end: [5, 0, 0] as [number, number, number]
                }
            };
            const ref = buildEdgeTopologyRef('fallback', hit, () => undefined);
            expect(ref).toEqual({
                featureId: 'fallback',
                kind: 'edge',
                fingerprint: hit.fingerprint
            });
        });
    });

    describe('buildEdgeLine', () => {
        it('builds a THREE.Line with userData from tessellated edge points', () => {
            const line = buildEdgeLine(
                3,
                {
                    edgeId: 7,
                    positions: new Float32Array([0, 0, 0, 1, 0, 0, 2, 0, 0]),
                    pointCount: 3,
                    bodyId: 'body-1',
                    fingerprint: {
                        curveType: 'line',
                        length: 2,
                        start: [0, 0, 0],
                        end: [2, 0, 0]
                    }
                },
                new THREE.LineBasicMaterial()
            );
            expect(line.userData.solidId).toBe(3);
            expect(line.userData.edgeId).toBe(7);
            expect(line.userData.bodyId).toBe('body-1');
            expect(line.userData.fingerprint).toBeDefined();
            expect(line.geometry.attributes.position.count).toBe(3);
        });
    });

    describe('raycastEdge', () => {
        let camera: THREE.PerspectiveCamera;
        let raycaster: THREE.Raycaster;

        beforeEach(() => {
            camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
            camera.position.set(0, 0, 5);
            camera.lookAt(0, 0, 0);
            camera.updateMatrixWorld();
            raycaster = new THREE.Raycaster();
        });

        it('returns undefined when no lines are provided', () => {
            const hit = raycastEdge([], raycaster, { x: 0, y: 0 }, camera);
            expect(hit).toBeUndefined();
        });

        it('returns the closest edge line intersected by the ray', () => {
            const line = buildEdgeLine(
                1,
                { edgeId: 1, positions: new Float32Array([-1, 0, 0, 1, 0, 0]), pointCount: 2 },
                new THREE.LineBasicMaterial()
            );
            const hit = raycastEdge([line], raycaster, { x: 0, y: 0 }, camera, 0.5);
            expect(hit).toBeDefined();
            expect(hit?.solidId).toBe(1);
            expect(hit?.edgeId).toBe(1);
        });

        it('returns undefined when the pointer is far from the line', () => {
            const line = buildEdgeLine(
                1,
                { edgeId: 1, positions: new Float32Array([-1, 1, 0, 1, 1, 0]), pointCount: 2 },
                new THREE.LineBasicMaterial()
            );
            const hit = raycastEdge([line], raycaster, { x: 0, y: 0 }, camera, 0.05);
            expect(hit).toBeUndefined();
        });
    });

    describe('section-filtered line raycasts', () => {
        let camera: THREE.PerspectiveCamera;

        beforeEach(() => {
            camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
            camera.position.set(0, 0, 5);
            camera.lookAt(0, 0, 0);
            camera.updateMatrixWorld(true);
        });

        it('rejects a clipped nearest line before selecting the retained line behind it', () => {
            const clipped = edgeLineWithPoints(1, 10, [-1, 0, 1, 1, 0, 1]);
            const visible = edgeLineWithPoints(2, 11, [-1, 0, -1, 1, 0, -1]);
            const ndc = { x: 0, y: 0 };
            expect(raycastEdge([visible, clipped], new THREE.Raycaster(), ndc, camera, 0.1)?.edgeId).toBe(10);
            const filter = createSectionHitFilter(edgeClip());
            const hit = raycastEdge([visible, clipped], new THREE.Raycaster(), ndc, camera, 0.1, filter);
            expect(hit?.solidId).toBe(2);
            expect(hit?.edgeId).toBe(11);
        });

        it('clips a crossing line to its retained subsegment when the closest original point is clipped', () => {
            const clip = edgeClip();
            const line = edgeLineWithPoints(1, 7, [0, 0.02, -1, 0, 0, 1]);
            const ndc = { x: 0, y: 0 };
            const unfiltered = raycastLine([line], new THREE.Raycaster(), ndc, camera, 0.02);
            expect(unfiltered?.point.z).toBeCloseTo(1, 6);
            expect(unfiltered?.line.userData.edgeId).toBe(7);

            const pointOnlyFilter = {
                acceptsPoint: (point: { x: number; y: number; z: number }) => isPointRetained(clip, point.x, point.y, point.z)
            };
            expect(raycastEdge([line], new THREE.Raycaster(), ndc, camera, 0.02, pointOnlyFilter)).toBeUndefined();

            const filter = createSectionHitFilter(clip);
            const clipped = raycastLine([line], new THREE.Raycaster(), ndc, camera, 0.02, filter);
            expect(clipped?.line.userData.edgeId).toBe(7);
            expect(clipped?.point.y).toBeCloseTo(0.01, 6);
            expect(clipped?.point.z).toBeCloseTo(0, 6);
            expect(raycastEdge([line], new THREE.Raycaster(), ndc, camera, 0.02, filter)?.edgeId).toBe(7);
            // The retained subsegment is 0.01 away from the center ray, so a tighter threshold rejects it.
            expect(raycastEdge([line], new THREE.Raycaster(), ndc, camera, 0.005, filter)).toBeUndefined();
        });

        it('handles a crossing curved-edge polyline segment by segment', () => {
            const clip = edgeClip();
            const polyline = edgeLineWithPoints(1, 8, [0, 0.02, -1, 0, 0.01, -0.25, 0, 0, 1]);
            const ndc = { x: 0, y: 0 };
            const filter = createSectionHitFilter(clip);
            const hit = raycastLine([polyline], new THREE.Raycaster(), ndc, camera, 0.02, filter);
            expect(hit?.line.userData.edgeId).toBe(8);
            expect(hit?.point.y).toBeCloseTo(0.008, 6);
            expect(hit?.point.z).toBeCloseTo(0, 6);
            expect(raycastEdge([polyline], new THREE.Raycaster(), ndc, camera, 0.002, filter)).toBeUndefined();
        });

        it('supports curve lines through raycastLine with the same filtering', () => {
            const curve = edgeLineWithPoints(99, 99, [0, 0.02, -1, 0, 0, 1]);
            curve.userData = { curveId: 'curve-1' };
            const filter = createSectionHitFilter(edgeClip());
            const hit = raycastLine([curve], new THREE.Raycaster(), { x: 0, y: 0 }, camera, 0.02, filter);
            expect(hit?.line.userData.curveId).toBe('curve-1');
        });

        it('keeps coplanar and grazing edge lines within tolerance', () => {
            const clip = edgeClip();
            const filter = createSectionHitFilter(clip);
            const tolerance = clip.tolerance;
            const ndc = { x: 0, y: 0 };
            for (const [z, visible] of [
                [0, true],
                [tolerance * 0.5, true],
                [tolerance * 2, false],
                [-1, true]
            ] as const) {
                const line = edgeLineWithPoints(1, 5, [-1, 0, z, 1, 0, z]);
                expect(raycastEdge([line], new THREE.Raycaster(), ndc, camera, 0.01, filter) !== undefined).toBe(visible);
            }
        });

        it('skips non-finite intersections before choosing the nearest filtered line', () => {
            const clip = edgeClip();
            const filter = createSectionHitFilter(clip);
            const first = edgeLineWithPoints(1, 1, [-1, 0, 1, 1, 0, 1]);
            const second = edgeLineWithPoints(2, 2, [-1, 0, -1, 1, 0, -1]);
            const raycaster = {
                setFromCamera: () => undefined,
                params: { Line: { threshold: 0.05 } },
                intersectObjects: () => [
                    { object: first, distance: 1, point: new THREE.Vector3(NaN, 0, 0), index: 0 },
                    { object: second, distance: 2, point: new THREE.Vector3(0, 0, -1), index: 0 }
                ]
            } as unknown as THREE.Raycaster;
            const hit = raycastEdge([first, second], raycaster, { x: 0, y: 0 }, camera, 0.05, filter);
            expect(hit?.edgeId).toBe(2);
        });
    });

    describe('EdgeHighlighter', () => {
        let group: THREE.Group;
        let highlighter: EdgeHighlighter;

        beforeEach(() => {
            group = new THREE.Group();
            highlighter = new EdgeHighlighter(new THREE.Color(0x00aaff));
            highlighter.attach(group);
        });

        afterEach(() => {
            highlighter.dispose();
        });

        it('starts invisible and becomes visible after highlighting', () => {
            expect(highlighter.isActive).toBe(false);
            const line = buildEdgeLine(
                1,
                { edgeId: 1, positions: new Float32Array([0, 0, 0, 1, 0, 0]), pointCount: 2 },
                new THREE.LineBasicMaterial()
            );
            highlighter.highlight(line);
            expect(highlighter.isActive).toBe(true);
            const highlightLine = group.getObjectByName('cad-edge-highlight');
            expect(highlightLine?.visible).toBe(true);
        });

        it('clears the highlight', () => {
            const line = buildEdgeLine(
                1,
                { edgeId: 1, positions: new Float32Array([0, 0, 0, 1, 0, 0]), pointCount: 2 },
                new THREE.LineBasicMaterial()
            );
            highlighter.highlight(line);
            highlighter.clear();
            expect(highlighter.isActive).toBe(false);
            const highlightLine = group.getObjectByName('cad-edge-highlight');
            expect(highlightLine?.visible).toBe(false);
        });
    });

    describe('drawing-dimension pick helpers', () => {
        const edgeRef = (featureId: string, length: number): TopologyRef => ({
            featureId,
            kind: 'edge',
            fingerprint: {
                curveType: 'line',
                length,
                start: [0, 0, 0],
                end: [length, 0, 0]
            }
        });

        describe('drawingDimensionTargetsNeeded', () => {
            it('needs two edges for distance and one for radius/diameter', () => {
                expect(drawingDimensionTargetsNeeded('distance')).toBe(2);
                expect(drawingDimensionTargetsNeeded('radius')).toBe(1);
                expect(drawingDimensionTargetsNeeded('diameter')).toBe(1);
            });
        });

        describe('appendDrawingDimensionTarget', () => {
            it('completes a radius dimension on the first edge', () => {
                const state = appendDrawingDimensionTarget([], edgeRef('f1', 5), 'radius');
                expect(state.targets).toHaveLength(1);
                expect(state.complete).toBe(true);
            });

            it('needs two distinct edges for a distance dimension', () => {
                const first = appendDrawingDimensionTarget([], edgeRef('f1', 5), 'distance');
                expect(first.complete).toBe(false);
                const second = appendDrawingDimensionTarget(first.targets, edgeRef('f2', 7), 'distance');
                expect(second.targets).toHaveLength(2);
                expect(second.complete).toBe(true);
            });

            it('ignores an exact-duplicate fingerprint (degenerate self-distance)', () => {
                const first = appendDrawingDimensionTarget([], edgeRef('f1', 5), 'distance');
                const again = appendDrawingDimensionTarget(first.targets, edgeRef('f1', 5), 'distance');
                expect(again.targets).toHaveLength(1);
                expect(again.complete).toBe(false);
            });

            it('drops invalid refs and filters previously accumulated ones', () => {
                const invalid = { featureId: '', kind: 'edge', fingerprint: {} } as unknown as TopologyRef;
                const face = { featureId: 'f9', kind: 'face', fingerprint: {} } as unknown as TopologyRef;
                expect(appendDrawingDimensionTarget([], invalid, 'radius').complete).toBe(false);
                expect(appendDrawingDimensionTarget([], face, 'radius').targets).toHaveLength(0);
                const cleaned = appendDrawingDimensionTarget([invalid, edgeRef('f1', 5)], edgeRef('f2', 7), 'distance');
                expect(cleaned.targets.map((t) => t.featureId)).toEqual(['f1', 'f2']);
                expect(cleaned.complete).toBe(true);
            });

            it('caps targets at the kind arity', () => {
                const full = appendDrawingDimensionTarget([edgeRef('f1', 5)], edgeRef('f2', 7), 'radius');
                expect(full.targets.map((t) => t.featureId)).toEqual(['f1']);
                expect(full.complete).toBe(true);
            });
        });

        describe('drawing-dimension pick broker', () => {
            afterEach(() => {
                cancelDrawingDimensionPick();
            });

            it('publishes requests to subscribers and clears on cancel', () => {
                const seen: (DrawingDimensionPickRequest | undefined)[] = [];
                const unsubscribe = onDrawingDimensionPickRequest((request) => seen.push(request));
                try {
                    expect(getDrawingDimensionPickRequest()).toBeUndefined();
                    requestDrawingDimensionPick({ kind: 'distance' });
                    expect(getDrawingDimensionPickRequest()).toEqual({ kind: 'distance' });
                    cancelDrawingDimensionPick();
                    expect(getDrawingDimensionPickRequest()).toBeUndefined();
                    expect(seen).toEqual([{ kind: 'distance' }, undefined]);
                } finally {
                    unsubscribe();
                }
            });

            it('replacing a request notifies with the latest kind', () => {
                const seen: (DrawingDimensionPickRequest | undefined)[] = [];
                const unsubscribe = onDrawingDimensionPickRequest((request) => seen.push(request));
                try {
                    requestDrawingDimensionPick({ kind: 'distance' });
                    requestDrawingDimensionPick({ kind: 'radius' });
                    expect(getDrawingDimensionPickRequest()).toEqual({ kind: 'radius' });
                    expect(seen).toEqual([{ kind: 'distance' }, { kind: 'radius' }]);
                } finally {
                    unsubscribe();
                }
            });

            it('forwards published edge hits to hit subscribers only', () => {
                const requests: (DrawingDimensionPickRequest | undefined)[] = [];
                const hits: TopologyRef[] = [];
                const unsubscribeRequest = onDrawingDimensionPickRequest((request) => requests.push(request));
                const unsubscribeHit = onDrawingDimensionEdgeHit((ref) => hits.push(ref));
                try {
                    requestDrawingDimensionPick({ kind: 'radius' });
                    publishDrawingDimensionEdgeHit(edgeRef('f1', 5));
                    expect(hits).toHaveLength(1);
                    expect(hits[0].featureId).toBe('f1');
                    // Hits never leak into request notifications.
                    expect(requests).toEqual([{ kind: 'radius' }]);
                } finally {
                    unsubscribeRequest();
                    unsubscribeHit();
                }
            });

            it('unsubscribed listeners stop receiving notifications', () => {
                const seen: (DrawingDimensionPickRequest | undefined)[] = [];
                const unsubscribe = onDrawingDimensionPickRequest((request) => seen.push(request));
                unsubscribe();
                requestDrawingDimensionPick({ kind: 'diameter' });
                expect(seen).toHaveLength(0);
            });
        });
    });
});
