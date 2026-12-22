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

/**
 * Face-picking helpers for the CAD viewport.
 *
 * Maps three.js raycast hits to source face indices and assembles
 * fingerprint-based {@link TopologyRef} objects for sketch-on-face and external
 * geometry. Picks bind to the owning body's current tip feature so references
 * survive downstream boolean or pocket operations on the same body.
 *
 * @module nuke-cad/browser/widgets
 */

import * as THREE from 'three';
import { type TopologyRef, type FaceFingerprint } from '../../../common/topology-refs';

/** Per-face tessellation data consumed by the viewport. */
export interface TessFaceData {
    readonly faceId: number;
    readonly nodes: number[][];
    readonly triangles: number[][];
    readonly bodyId?: string;
    readonly fingerprint?: FaceFingerprint;
}

/** A single raycast hit against a tessellated face mesh. */
export interface FacePickHit {
    readonly solidId: number;
    readonly faceId: number;
    readonly bodyId?: string;
    readonly mesh: THREE.Mesh;
    readonly fingerprint?: FaceFingerprint;
    /** World-space intersection point on the face, when available. */
    readonly point?: THREE.Vector3;
}

/**
 * One distinct face under the pointer, ordered by ray distance.
 *
 * Used by Select Other: a ray through nested or overlapping solids hits many
 * faces, and only the solidId/faceId pair identifies a candidate (one face can
 * be hit twice — entering and exiting a shell).
 */
export interface FacePickCandidate {
    readonly solidId: number;
    readonly faceId: number;
    readonly bodyId?: string;
    /** Ray distance from the camera to this hit, in world units. */
    readonly distance: number;
    /** World-space intersection point on the face, when available. */
    readonly point?: THREE.Vector3;
    readonly mesh: THREE.Mesh;
}

/** Structural world-space point shared by pick filters. */
export interface PickPoint3D {
    readonly x: number;
    readonly y: number;
    readonly z: number;
}

/** Optional world-space visibility filter for face raycasts. */
export interface FacePickFilter {
    /** True when the world-space intersection point is visible/retained. */
    readonly acceptsPoint: (point: PickPoint3D) => boolean;
}

function isFinitePoint<T extends PickPoint3D>(point: T | undefined): point is T {
    return point !== undefined && Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z);
}

/**
 * Build a TopologyRef for a picked face.
 *
 * The reference points at the current tip feature of the body that owns the
 * picked face. ``resolveBodyTipFeature`` maps a body id to the most recent
 * non-suppressed solid-producing feature targeting that body; when the mapping
 * is unavailable the reference falls back to the supplied fallback feature id.
 */
export function buildTopologyRef(
    fallbackFeatureId: string,
    hit: FacePickHit,
    resolveBodyTipFeature?: (bodyId: string) => string | undefined
): TopologyRef | undefined {
    if (hit.fingerprint === undefined) {
        return undefined;
    }
    const featureId =
        hit.bodyId !== undefined && resolveBodyTipFeature !== undefined
            ? (resolveBodyTipFeature(hit.bodyId) ?? fallbackFeatureId)
            : fallbackFeatureId;
    return {
        featureId,
        kind: 'face',
        fingerprint: hit.fingerprint
    };
}

/** Convert a DOM pointer position to normalized device coordinates. */
export function pointerToNdc(clientX: number, clientY: number, rect: DOMRect): { x: number; y: number } {
    return {
        x: ((clientX - rect.left) / rect.width) * 2 - 1,
        y: -((clientY - rect.top) / rect.height) * 2 + 1
    };
}

/**
 * Raycast against the viewport face meshes and return the closest hit.
 *
 * ``meshes`` is expected to be the array of per-face meshes built by the
 * viewport; each mesh's ``userData`` must contain ``solidId`` and ``faceId``,
 * and its geometry must correspond to a {@link TessFaceData} entry carrying a
 * fingerprint. The optional `filter` rejects invisible intersections before
 * selecting the nearest retained hit; omitting it preserves the original
 * nearest-intersection path.
 */
export function raycastFace(
    meshes: readonly THREE.Mesh[],
    raycaster: THREE.Raycaster,
    ndc: { x: number; y: number },
    camera: THREE.Camera,
    filter?: FacePickFilter
): FacePickHit | undefined {
    raycaster.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), camera);
    const intersects = raycaster.intersectObjects([...meshes], false);
    if (intersects.length === 0) {
        return undefined;
    }
    if (filter === undefined) {
        // Unsectioned path stays exactly the original nearest-intersection pick.
        const first = intersects[0];
        const object = first.object;
        const data = object.userData as {
            solidId?: number;
            faceId?: number;
            bodyId?: string;
            fingerprint?: FaceFingerprint;
        };
        if (typeof data.solidId !== 'number' || typeof data.faceId !== 'number') {
            return undefined;
        }
        return {
            solidId: data.solidId,
            faceId: data.faceId,
            bodyId: data.bodyId,
            mesh: object as THREE.Mesh,
            fingerprint: data.fingerprint,
            point: first.point.clone()
        };
    }
    let best:
        | {
              object: THREE.Object3D;
              solidId: number;
              faceId: number;
              bodyId?: string;
              fingerprint?: FaceFingerprint;
              point: THREE.Vector3;
              distance: number;
          }
        | undefined;
    for (const intersection of intersects) {
        const object = intersection.object;
        const data = object.userData as {
            solidId?: number;
            faceId?: number;
            bodyId?: string;
            fingerprint?: FaceFingerprint;
        };
        if (typeof data.solidId !== 'number' || typeof data.faceId !== 'number') {
            continue;
        }
        const point = intersection.point;
        const distance = intersection.distance;
        if (!isFinitePoint(point) || !Number.isFinite(distance) || distance < 0 || !filter.acceptsPoint(point)) {
            continue;
        }
        if (best === undefined || distance < best.distance) {
            best = {
                object,
                solidId: data.solidId,
                faceId: data.faceId,
                bodyId: data.bodyId,
                fingerprint: data.fingerprint,
                point,
                distance
            };
        }
    }
    if (best === undefined) {
        return undefined;
    }
    return {
        solidId: best.solidId,
        faceId: best.faceId,
        bodyId: best.bodyId,
        mesh: best.object as THREE.Mesh,
        fingerprint: best.fingerprint,
        point: best.point.clone()
    };
}

/**
 * Collapse candidate hits to distinct `solidId:faceId` faces.
 *
 * Keeps the nearest hit per face, orders the result by distance, and caps the
 * list at `limit` (default 16). Pure: unit tests pass fakes.
 */
export function dedupeFaceCandidates(candidates: readonly FacePickCandidate[], limit = 16): FacePickCandidate[] {
    const ordered = [...candidates].sort((a, b) => a.distance - b.distance);
    const seen = new Set<string>();
    const result: FacePickCandidate[] = [];
    for (const candidate of ordered) {
        if (result.length >= limit) {
            break;
        }
        const key = `${candidate.solidId}:${candidate.faceId}`;
        if (seen.has(key)) {
            continue;
        }
        seen.add(key);
        result.push(candidate);
    }
    return result;
}

/**
 * Raycast against the viewport face meshes and return every distinct face
 * under the pointer, nearest first.
 *
 * `meshes` is the same pick pool as {@link raycastFace}. Intersections with
 * invalid (missing or non-numeric) `solidId`/`faceId` userData are ignored so a
 * helper mesh can never become a Select Other candidate. The optional `filter`
 * is applied before deduplication and the `limit` cap, so clipped foreground
 * hits cannot consume the 16-item candidate budget.
 */
export function raycastFaceCandidates(
    meshes: readonly THREE.Mesh[],
    raycaster: THREE.Raycaster,
    ndc: { x: number; y: number },
    camera: THREE.Camera,
    limit = 16,
    filter?: FacePickFilter
): FacePickCandidate[] {
    raycaster.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), camera);
    const intersects = raycaster.intersectObjects([...meshes], false);
    const candidates: FacePickCandidate[] = [];
    for (const intersection of intersects) {
        const object = intersection.object;
        const data = object.userData as {
            solidId?: number;
            faceId?: number;
            bodyId?: string;
        };
        if (typeof data.solidId !== 'number' || typeof data.faceId !== 'number') {
            continue;
        }
        if (filter !== undefined) {
            const point = intersection.point;
            const distance = intersection.distance;
            if (!isFinitePoint(point) || !Number.isFinite(distance) || distance < 0 || !filter.acceptsPoint(point)) {
                continue;
            }
        }
        candidates.push({
            solidId: data.solidId,
            faceId: data.faceId,
            bodyId: data.bodyId,
            distance: intersection.distance,
            point: intersection.point.clone(),
            mesh: object as THREE.Mesh
        });
    }
    return dedupeFaceCandidates(candidates, limit);
}

function _normalized(v: [number, number, number]): [number, number, number] {
    const length = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
    if (length === 0) {
        return [0, 0, 0];
    }
    return [v[0] / length, v[1] / length, v[2] / length];
}

function _cross(a: [number, number, number], b: [number, number, number]): [number, number, number] {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function _dot(a: [number, number, number], b: [number, number, number]): number {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/**
 * Return a deterministic in-plane x-direction for a face normal.
 *
 * Matches the basis used by `_workplane_from_face` in the Python backend so
 * viewport UV coordinates align with the hole builder's workplane.
 */
function _deterministicXDir(normal: [number, number, number]): [number, number, number] {
    const [, , nz] = normal;
    const fallback: [number, number, number] = Math.abs(nz) < 0.999 ? [-normal[1], normal[0], 0] : [1, 0, 0];
    return _normalized(fallback);
}

/**
 * Project a face pick hit into the face's local [u, v] workplane coordinates.
 *
 * The workplane origin is the fingerprint's face centroid and its axes are the
 * deterministic x-direction plus y = normal × x. Returns undefined when the
 * required fingerprint fields are missing.
 */
export function projectHitToFaceUv(hit: FacePickHit): [number, number] | undefined {
    if (hit.point === undefined || hit.fingerprint === undefined) {
        return undefined;
    }
    const center = hit.fingerprint.center;
    const normal = hit.fingerprint.normal;
    if (center === undefined || normal === undefined) {
        return undefined;
    }
    const xDir = _deterministicXDir(normal);
    const yDir = _cross(normal, xDir);
    const rel: [number, number, number] = [hit.point.x - center[0], hit.point.y - center[1], hit.point.z - center[2]];
    return [_dot(rel, xDir), _dot(rel, yDir)];
}

/** Reusable highlighter that overlays a translucent mesh on the hovered face. */
export class FaceHighlighter {
    private readonly highlightMesh: THREE.Mesh;
    private highlighted?: THREE.Mesh;

    constructor(color: THREE.Color) {
        const material = new THREE.MeshBasicMaterial({
            color,
            transparent: true,
            opacity: 0.35,
            depthTest: false,
            side: THREE.DoubleSide
        });
        this.highlightMesh = new THREE.Mesh(new THREE.BufferGeometry(), material);
        this.highlightMesh.name = 'cad-face-highlight';
        this.highlightMesh.visible = false;
        this.highlightMesh.renderOrder = 1000;
    }

    /** Attach the highlight mesh to a parent (the model group). */
    attach(parent: THREE.Object3D): void {
        parent.add(this.highlightMesh);
    }

    /** Detach and dispose resources. */
    dispose(): void {
        this.highlightMesh.geometry.dispose();
        (this.highlightMesh.material as THREE.Material).dispose();
        this.highlightMesh.removeFromParent();
    }

    /** Highlight the given source mesh. */
    highlight(mesh: THREE.Mesh): void {
        if (this.highlighted === mesh) {
            return;
        }
        this.highlighted = mesh;
        this.highlightMesh.geometry.dispose();
        this.highlightMesh.geometry = mesh.geometry.clone();
        this.highlightMesh.matrix.copy(mesh.matrixWorld);
        this.highlightMesh.matrixAutoUpdate = false;
        this.highlightMesh.visible = true;
    }

    /** Clear the highlight. */
    clear(): void {
        this.highlighted = undefined;
        this.highlightMesh.visible = false;
    }

    /** Keep the translucent overlay clipped like the rendered section faces. */
    setClippingPlanes(planes: readonly THREE.Plane[] | null): void {
        const material = this.highlightMesh.material as THREE.MeshBasicMaterial;
        material.clippingPlanes = planes === null ? null : [...planes];
        material.needsUpdate = true;
    }

    /** True when a face is currently highlighted. */
    get isActive(): boolean {
        return this.highlighted !== undefined;
    }
}
