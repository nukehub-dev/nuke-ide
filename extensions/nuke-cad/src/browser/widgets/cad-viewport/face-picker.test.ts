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

import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { sectionDistanceTolerance, type SectionBoundingBox } from '../../viewer-core/section-plane';
import {
    buildTopologyRef,
    dedupeFaceCandidates,
    pointerToNdc,
    projectHitToFaceUv,
    raycastFace,
    raycastFaceCandidates,
    type FacePickCandidate
} from './face-picker';
import { createSectionHitFilter, sectionClipFromState, type SectionClip } from './section-geometry';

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

function clipFor(
    axis: 'x' | 'y' | 'z',
    fraction: number,
    flip: boolean,
    box: SectionBoundingBox = { min: [-1, -1, -2], max: [1, 1, 2] }
): SectionClip {
    const clip = sectionClipFromState({ axis, flip, fraction }, box);
    if (clip === undefined) {
        throw new Error('expected a clip');
    }
    return clip;
}

function axisPlaneMesh(axis: 'x' | 'y' | 'z', coordinate: number, solidId: number, faceId: number): THREE.Mesh {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    if (axis === 'x') {
        mesh.rotation.y = Math.PI / 2;
        mesh.position.x = coordinate;
    } else if (axis === 'y') {
        mesh.rotation.x = Math.PI / 2;
        mesh.position.y = coordinate;
    } else {
        mesh.position.z = coordinate;
    }
    mesh.userData = { solidId, faceId };
    mesh.updateMatrixWorld(true);
    return mesh;
}

function cameraAlong(axis: 'x' | 'y' | 'z'): THREE.PerspectiveCamera {
    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
    if (axis === 'x') {
        camera.position.set(10, 0, 0);
    } else if (axis === 'y') {
        camera.position.set(0, 10, 0);
    } else {
        camera.position.set(0, 0, 10);
    }
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld(true);
    return camera;
}

describe('face-picker', () => {
    describe('pointerToNdc', () => {
        it('maps the top-left corner to (-1, 1)', () => {
            const rect = makeRect(0, 0, 200, 100);
            expect(pointerToNdc(0, 0, rect)).toEqual({ x: -1, y: 1 });
        });

        it('maps the center to (0, 0)', () => {
            const rect = makeRect(0, 0, 200, 100);
            expect(pointerToNdc(100, 50, rect)).toEqual({ x: 0, y: 0 });
        });

        it('maps the bottom-right corner to (1, -1)', () => {
            const rect = makeRect(0, 0, 200, 100);
            expect(pointerToNdc(200, 100, rect)).toEqual({ x: 1, y: -1 });
        });

        it('accounts for a non-zero rectangle origin', () => {
            const rect = makeRect(50, 20, 200, 100);
            expect(pointerToNdc(150, 70, rect)).toEqual({ x: 0, y: 0 });
        });
    });

    describe('buildTopologyRef', () => {
        it('returns undefined when the hit has no fingerprint', () => {
            const hit = { solidId: 1, faceId: 2, mesh: undefined as unknown as import('three').Mesh };
            expect(buildTopologyRef('feature-1', hit as import('./face-picker').FacePickHit)).toBeUndefined();
        });

        it('builds a TopologyRef from a face hit', () => {
            const mesh = {} as import('three').Mesh;
            const hit = {
                solidId: 1,
                faceId: 2,
                mesh,
                fingerprint: {
                    surfaceType: 'plane' as const,
                    area: 10,
                    center: [0, 0, 0] as [number, number, number],
                    normal: [0, 0, 1] as [number, number, number]
                }
            };
            const ref = buildTopologyRef('feature-1', hit);
            expect(ref).toEqual({
                featureId: 'feature-1',
                kind: 'face',
                fingerprint: hit.fingerprint
            });
        });

        it('resolves the body tip feature when bodyId is present', () => {
            const mesh = {} as import('three').Mesh;
            const hit = {
                solidId: 1,
                faceId: 2,
                bodyId: 'body-a',
                mesh,
                fingerprint: {
                    surfaceType: 'plane' as const,
                    area: 10,
                    center: [0, 0, 0] as [number, number, number],
                    normal: [0, 0, 1] as [number, number, number]
                }
            };
            const ref = buildTopologyRef('fallback', hit, (bodyId) => (bodyId === 'body-a' ? 'body-tip' : undefined));
            expect(ref).toEqual({
                featureId: 'body-tip',
                kind: 'face',
                fingerprint: hit.fingerprint
            });
        });

        it('falls back to the supplied feature id when body tip resolution fails', () => {
            const mesh = {} as import('three').Mesh;
            const hit = {
                solidId: 1,
                faceId: 2,
                bodyId: 'body-a',
                mesh,
                fingerprint: {
                    surfaceType: 'plane' as const,
                    area: 10,
                    center: [0, 0, 0] as [number, number, number],
                    normal: [0, 0, 1] as [number, number, number]
                }
            };
            const ref = buildTopologyRef('fallback', hit, () => undefined);
            expect(ref).toEqual({
                featureId: 'fallback',
                kind: 'face',
                fingerprint: hit.fingerprint
            });
        });
    });

    describe('projectHitToFaceUv', () => {
        it('returns undefined when the hit lacks a point or fingerprint', () => {
            const hit = { solidId: 1, faceId: 1, mesh: {} as import('three').Mesh };
            expect(projectHitToFaceUv(hit as import('./face-picker').FacePickHit)).toBeUndefined();
        });

        it('projects a point on a Z-normal face to the expected UV', () => {
            const hit = {
                solidId: 1,
                faceId: 1,
                mesh: {} as THREE.Mesh,
                point: new THREE.Vector3(2, 3, 0),
                fingerprint: {
                    surfaceType: 'plane' as const,
                    area: 10,
                    center: [0, 0, 0] as [number, number, number],
                    normal: [0, 0, 1] as [number, number, number]
                }
            };
            expect(projectHitToFaceUv(hit)).toEqual([2, 3]);
        });

        it('uses the deterministic basis for a Y-normal face', () => {
            const hit = {
                solidId: 1,
                faceId: 1,
                mesh: {} as THREE.Mesh,
                point: new THREE.Vector3(1, 0, 2),
                fingerprint: {
                    surfaceType: 'plane' as const,
                    area: 10,
                    center: [0, 0, 0] as [number, number, number],
                    normal: [0, 1, 0] as [number, number, number]
                }
            };
            expect(projectHitToFaceUv(hit)).toEqual([-1, 2]);
        });
    });

    describe('raycastFaceCandidates', () => {
        const camera = {} as THREE.Camera;
        const ndc = { x: 0, y: 0 };

        const mesh = (userData: Record<string, unknown>): THREE.Mesh => ({ userData }) as unknown as THREE.Mesh;

        const raycasterOf = (intersections: readonly { object: THREE.Mesh; distance: number; point: THREE.Vector3 }[]): THREE.Raycaster =>
            ({
                setFromCamera: () => undefined,
                intersectObjects: () => intersections
            }) as unknown as THREE.Raycaster;

        it('maps valid hits in distance order and skips invalid userData', () => {
            const near = mesh({ solidId: 1, faceId: 2, bodyId: 'body-a' });
            const badType = mesh({ solidId: '1', faceId: 2 });
            const missing = mesh({});
            const far = mesh({ solidId: 3, faceId: 4 });
            const result = raycastFaceCandidates(
                [near, far],
                raycasterOf([
                    { object: near, distance: 1.25, point: new THREE.Vector3(0, 0, 1) },
                    { object: badType, distance: 2, point: new THREE.Vector3(0, 0, 2) },
                    { object: missing, distance: 3, point: new THREE.Vector3(0, 0, 3) },
                    { object: far, distance: 4.5, point: new THREE.Vector3(0, 0, 4) }
                ]),
                ndc,
                camera
            );

            expect(result.map((entry) => `${entry.solidId}:${entry.faceId}`)).toEqual(['1:2', '3:4']);
            expect(result[0].bodyId).toBe('body-a');
            expect(result[0].distance).toBe(1.25);
            expect(result[0].point?.toArray()).toEqual([0, 0, 1]);
            expect(result[1].bodyId).toBeUndefined();
        });

        it('dedupes a face hit twice (entering and exiting a shell), keeping the nearest', () => {
            const shell = mesh({ solidId: 2, faceId: 7, bodyId: 'body-b' });
            const cap = mesh({ solidId: 2, faceId: 8 });
            const result = raycastFaceCandidates(
                [shell, cap],
                raycasterOf([
                    { object: shell, distance: 1, point: new THREE.Vector3(0, 0, 1) },
                    { object: cap, distance: 2, point: new THREE.Vector3(0, 0, 2) },
                    { object: shell, distance: 5, point: new THREE.Vector3(0, 0, 5) }
                ]),
                ndc,
                camera
            );

            expect(result.map((entry) => `${entry.solidId}:${entry.faceId}`)).toEqual(['2:7', '2:8']);
            expect(result[0].distance).toBe(1);
        });

        it('caps the list at the limit', () => {
            const meshes = [1, 2, 3, 4].map((faceId) => mesh({ solidId: 1, faceId }));
            const result = raycastFaceCandidates(
                meshes,
                raycasterOf(meshes.map((object, index) => ({ object, distance: index + 1, point: new THREE.Vector3() }))),
                ndc,
                camera,
                2
            );

            expect(result.map((entry) => entry.faceId)).toEqual([1, 2]);
        });

        it('returns no candidates when the ray misses', () => {
            expect(raycastFaceCandidates([], raycasterOf([]), ndc, camera)).toEqual([]);
        });
    });

    describe('section-filtered face raycasts', () => {
        it('converts the study ray for both orientations and leaves unsectioned order unchanged', () => {
            const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
            camera.position.set(0, 0, 6);
            camera.updateMatrixWorld(true);
            const meshes = [1, -1].map((z, index) => axisPlaneMesh('z', z, index + 1, 1));
            const ndc = { x: 0, y: 0 };
            const box = { min: [-1, -1, -2], max: [1, 1, 2] };

            const unfilteredHit = raycastFace(meshes, new THREE.Raycaster(), ndc, camera);
            expect(unfilteredHit?.solidId).toBe(1);
            expect(unfilteredHit?.point?.z).toBeCloseTo(1, 6);
            const unfilteredCandidates = raycastFaceCandidates(meshes, new THREE.Raycaster(), ndc, camera);
            expect(unfilteredCandidates.map((candidate) => candidate.solidId)).toEqual([1, 2]);
            expect(unfilteredCandidates[0].distance).toBeCloseTo(5, 6);
            expect(unfilteredCandidates[1].distance).toBeCloseTo(7, 6);

            for (const flip of [false, true]) {
                const clip = sectionClipFromState({ axis: 'z', flip, fraction: 0.5 }, box);
                if (clip === undefined) {
                    throw new Error('expected a clip');
                }
                const filter = createSectionHitFilter(clip);
                const expected = flip ? 1 : 2;
                const hit = raycastFace(meshes, new THREE.Raycaster(), ndc, camera, filter);
                expect(hit?.solidId).toBe(expected);
                const candidates = raycastFaceCandidates(meshes, new THREE.Raycaster(), ndc, camera, 16, filter);
                expect(candidates.map((candidate) => candidate.solidId)).toEqual([expected]);
            }
        });

        it('supports X/Y/Z, offsets 0/0.5/1 and both orientations with real meshes', () => {
            const box = { min: [0, 0, 0], max: [2, 2, 2] };
            const ndc = { x: 0, y: 0 };
            for (const axis of ['x', 'y', 'z'] as const) {
                for (const fraction of [0, 0.5, 1]) {
                    const offset = fraction * 2;
                    const low = axisPlaneMesh(axis, offset - 0.5, 1, 1);
                    const high = axisPlaneMesh(axis, offset + 0.5, 2, 1);
                    const camera = cameraAlong(axis);
                    const unfiltered = raycastFace([low, high], new THREE.Raycaster(), ndc, camera);
                    expect(unfiltered?.solidId).toBe(2);
                    for (const flip of [false, true]) {
                        const filter = createSectionHitFilter(clipFor(axis, fraction, flip, box));
                        const expected = flip ? 2 : 1;
                        expect(raycastFace([low, high], new THREE.Raycaster(), ndc, camera, filter)?.solidId).toBe(expected);
                        const candidates = raycastFaceCandidates([low, high], new THREE.Raycaster(), ndc, camera, 16, filter);
                        expect(candidates.map((candidate) => candidate.solidId)).toEqual([expected]);
                    }
                }
            }
        });

        it('keeps coplanar and grazing face hits within tolerance', () => {
            const clip = clipFor('z', 0.5, false);
            const tolerance = sectionDistanceTolerance({ min: [-1, -1, -2], max: [1, 1, 2] });
            expect(clip.tolerance).toBe(tolerance);
            const filter = createSectionHitFilter(clip);
            const camera = cameraAlong('z');
            for (const [z, visible] of [
                [0, true],
                [tolerance * 0.5, true],
                [tolerance * 2, false],
                [-1, true]
            ] as const) {
                const mesh = axisPlaneMesh('z', z, 1, 1);
                const hit = raycastFace([mesh], new THREE.Raycaster(), { x: 0, y: 0 }, camera, filter);
                expect(hit !== undefined).toBe(visible);
            }
        });

        it('filters before dedupe when the nearest intersection on a face is clipped', () => {
            const geometry = new THREE.BufferGeometry();
            geometry.setAttribute(
                'position',
                new THREE.BufferAttribute(
                    new Float32Array([-1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1, -1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1]),
                    3
                )
            );
            geometry.setIndex(new THREE.BufferAttribute(new Uint16Array([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]), 1));
            const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
            mesh.userData = { solidId: 2, faceId: 7, bodyId: 'body-b' };
            mesh.updateMatrixWorld(true);
            const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
            camera.position.set(0, 0, 6);
            camera.updateMatrixWorld(true);
            const filter = createSectionHitFilter(clipFor('z', 0.5, false));

            const unfiltered = raycastFace([mesh], new THREE.Raycaster(), { x: 0, y: 0 }, camera);
            expect(unfiltered?.solidId).toBe(2);
            expect(unfiltered?.point?.z).toBeCloseTo(1, 6);

            const filtered = raycastFace([mesh], new THREE.Raycaster(), { x: 0, y: 0 }, camera, filter);
            expect(filtered?.solidId).toBe(2);
            expect(filtered?.faceId).toBe(7);
            expect(filtered?.point?.z).toBeCloseTo(-1, 6);

            const candidates = raycastFaceCandidates([mesh], new THREE.Raycaster(), { x: 0, y: 0 }, camera, 16, filter);
            expect(candidates).toHaveLength(1);
            expect(candidates[0].solidId).toBe(2);
            expect(candidates[0].faceId).toBe(7);
            expect(candidates[0].distance).toBeCloseTo(7, 6);
            expect(candidates[0].point?.z).toBeCloseTo(-1, 6);
        });

        it('filters 17 clipped candidates before applying the 16-item limit', () => {
            const camera = {} as THREE.Camera;
            const ndc = { x: 0, y: 0 };
            const meshes: THREE.Mesh[] = [];
            const intersections: { object: THREE.Mesh; distance: number; point: THREE.Vector3 }[] = [];
            for (let index = 1; index <= 17; index++) {
                const object = { userData: { solidId: index, faceId: 1 } } as unknown as THREE.Mesh;
                meshes.push(object);
                intersections.push({ object, distance: index, point: new THREE.Vector3(0, 0, 1) });
            }
            const visible = { userData: { solidId: 18, faceId: 1 } } as unknown as THREE.Mesh;
            meshes.push(visible);
            intersections.push({ object: visible, distance: 18, point: new THREE.Vector3(0, 0, -1) });
            const raycaster = {
                setFromCamera: () => undefined,
                intersectObjects: () => intersections
            } as unknown as THREE.Raycaster;
            const filter = createSectionHitFilter(clipFor('z', 0.5, false));

            expect(raycastFace(meshes, raycaster, ndc, camera, filter)?.solidId).toBe(18);
            const candidates = raycastFaceCandidates(
                meshes,
                {
                    setFromCamera: () => undefined,
                    intersectObjects: () => intersections
                } as unknown as THREE.Raycaster,
                ndc,
                camera,
                16,
                filter
            );
            expect(candidates.map((candidate) => `${candidate.solidId}:${candidate.faceId}`)).toEqual(['18:1']);
        });

        it('skips clipped foreground occluders and ignores hidden solids omitted from the pick pool', () => {
            const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
            camera.position.set(0, 0, 6);
            camera.updateMatrixWorld(true);
            const clippedOccluder = axisPlaneMesh('z', 1, 1, 1);
            const hiddenOccluder = axisPlaneMesh('z', 0.5, 2, 1);
            const visible = axisPlaneMesh('z', -1, 3, 1);
            const filter = createSectionHitFilter(clipFor('z', 0.5, false));
            const pickable = [clippedOccluder, visible];
            expect(hiddenOccluder.userData.solidId).toBe(2);
            expect(raycastFace(pickable, new THREE.Raycaster(), { x: 0, y: 0 }, camera, filter)?.solidId).toBe(3);
            expect(
                raycastFaceCandidates(pickable, new THREE.Raycaster(), { x: 0, y: 0 }, camera, 16, filter).map(
                    (candidate) => candidate.solidId
                )
            ).toEqual([3]);
        });
    });

    describe('dedupeFaceCandidates', () => {
        const mesh = {} as THREE.Mesh;
        const candidate = (solidId: number, faceId: number, distance: number): FacePickCandidate => ({
            solidId,
            faceId,
            distance,
            mesh
        });

        it('sorts unsorted input by distance', () => {
            const result = dedupeFaceCandidates([candidate(1, 1, 5), candidate(2, 2, 1), candidate(3, 3, 3)]);
            expect(result.map((entry) => entry.distance)).toEqual([1, 3, 5]);
        });

        it('keeps the nearest hit per solid/face and drops later duplicates', () => {
            const result = dedupeFaceCandidates([candidate(1, 1, 4), candidate(1, 1, 2), candidate(1, 2, 3)]);
            expect(result.map((entry) => `${entry.solidId}:${entry.faceId}:${entry.distance}`)).toEqual(['1:1:2', '1:2:3']);
        });

        it('returns an empty list for a non-positive limit', () => {
            expect(dedupeFaceCandidates([candidate(1, 1, 1)], 0)).toEqual([]);
            expect(dedupeFaceCandidates([candidate(1, 1, 1)], -1)).toEqual([]);
        });
    });
});
