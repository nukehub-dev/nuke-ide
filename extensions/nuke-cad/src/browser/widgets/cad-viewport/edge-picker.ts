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
 * Edge-picking helpers for the CAD viewport.
 *
 * Maps three.js raycast hits against tessellated edge lines to stable
 * fingerprint-based {@link TopologyRef} objects for fillet, chamfer, draft, and
 * shell features. Edge picks bind to the owning body's current tip feature so
 * references survive downstream modifications on the same body.
 *
 * @module nuke-cad/browser/widgets
 */

import * as THREE from 'three';
import { validateTopologyRef, type TopologyRef, type EdgeFingerprint } from '../../../common/topology-refs';
import { type DrawingDimensionKind } from '../../../common/cad-drawing';
import { pointerToNdc, type FacePickFilter, type PickPoint3D } from './face-picker';

export { pointerToNdc };
export type { PickPoint3D };

/** Per-edge tessellation data consumed by the viewport. */
export interface TessEdgeData {
    readonly edgeId: number;
    /** XYZ triplets, `pointCount * 3` entries. */
    readonly positions: Float32Array;
    readonly pointCount: number;
    readonly bodyId?: string;
    readonly fingerprint?: EdgeFingerprint;
}

/** A single raycast hit against a tessellated edge line. */
export interface EdgePickHit {
    readonly solidId: number;
    readonly edgeId: number;
    readonly bodyId?: string;
    readonly line: THREE.Line;
    readonly fingerprint?: EdgeFingerprint;
}

/** Retained world-space subsegment returned by an edge/line pick filter. */
export interface PickSegment3D {
    readonly start: PickPoint3D;
    readonly end: PickPoint3D;
}

/**
 * Optional world-space visibility filter for line raycasts.
 *
 * `acceptsPoint` checks the original closest point on the line. When that
 * point is clipped, `clipSegment` supplies the retained subsegment so a
 * crossing line is still pickable up to the cut and never masked just because
 * one endpoint lies outside.
 */
export interface EdgePickFilter extends FacePickFilter {
    readonly clipSegment?: (start: PickPoint3D, end: PickPoint3D) => PickSegment3D | undefined;
}

/** One line raycast hit after optional visibility filtering. */
export interface LinePickHit {
    readonly line: THREE.Line;
    /** Ray distance in world units; nearest retained hit wins. */
    readonly distance: number;
    /** World-space hit point on the line/retained subsegment. */
    readonly point: THREE.Vector3;
}

function isFinitePickPoint<T extends PickPoint3D>(point: T | undefined): point is T {
    return point !== undefined && Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z);
}

/**
 * Resolve the world-space endpoints of the line segment that produced a
 * three.js Line intersection. Handles non-indexed lines/line segments/loops
 * (the CAD tessellation shape) and indexed buffers.
 */
function readLineSegmentWorld(object: THREE.Line, intersectionIndex: number, outStart: THREE.Vector3, outEnd: THREE.Vector3): boolean {
    const geometry = object.geometry as THREE.BufferGeometry | undefined;
    const attribute = geometry?.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (geometry === undefined || attribute === undefined || attribute.count < 2) {
        return false;
    }
    const drawStart = Math.max(0, geometry.drawRange.start);
    const indexAttribute = geometry.getIndex();
    let a = intersectionIndex;
    let b = -1;
    const lineLoop = (object as unknown as { isLineLoop?: boolean }).isLineLoop === true;
    if (indexAttribute !== null) {
        const drawEnd = Math.min(indexAttribute.count, geometry.drawRange.start + geometry.drawRange.count);
        const step = (object as unknown as { isLineSegments?: boolean }).isLineSegments === true ? 2 : 1;
        for (let i = drawStart; i + 1 < drawEnd; i += step) {
            if (indexAttribute.getX(i) === a) {
                b = indexAttribute.getX(i + 1);
                break;
            }
        }
        if (b < 0 && lineLoop && drawEnd - drawStart >= 2 && indexAttribute.getX(drawEnd - 1) === a) {
            b = indexAttribute.getX(drawStart);
        }
    } else {
        const drawEnd = Math.min(attribute.count, geometry.drawRange.start + geometry.drawRange.count);
        if (a < drawStart || a >= drawEnd) {
            return false;
        }
        b = a + 1;
        if (lineLoop && a === drawEnd - 1) {
            b = drawStart;
        }
        if (b < drawStart || b >= drawEnd) {
            return false;
        }
    }
    if (a < 0 || a >= attribute.count || b < 0 || b >= attribute.count) {
        return false;
    }
    outStart.fromBufferAttribute(attribute, a);
    outStart.applyMatrix4(object.matrixWorld);
    outEnd.fromBufferAttribute(attribute, b);
    outEnd.applyMatrix4(object.matrixWorld);
    return (
        Number.isFinite(outStart.x) &&
        Number.isFinite(outStart.y) &&
        Number.isFinite(outStart.z) &&
        Number.isFinite(outEnd.x) &&
        Number.isFinite(outEnd.y) &&
        Number.isFinite(outEnd.z)
    );
}

/**
 * Build a TopologyRef for a picked edge.
 *
 * The reference points at the current tip feature of the body that owns the
 * picked edge. ``resolveBodyTipFeature`` maps a body id to the most recent
 * non-suppressed solid-producing feature targeting that body; when the mapping
 * is unavailable the reference falls back to the supplied fallback feature id.
 */
export function buildEdgeTopologyRef(
    fallbackFeatureId: string,
    hit: EdgePickHit,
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
        kind: 'edge',
        fingerprint: hit.fingerprint
    };
}

/** Build a THREE.Line object from tessellated edge points. */
export function buildEdgeLine(solidId: number, edge: TessEdgeData, material: THREE.LineBasicMaterial): THREE.Line {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(edge.positions, 3));
    const line = new THREE.Line(geometry, material);
    line.userData = {
        solidId,
        edgeId: edge.edgeId,
        bodyId: edge.bodyId,
        fingerprint: edge.fingerprint
    };
    return line;
}

/**
 * Raycast against line objects and return the nearest retained hit.
 *
 * Without `filter` this is the original nearest-intersection pick, preserving
 * unsectioned ordering and allocation behavior. With `filter`, invisible
 * intersections are rejected before selecting the nearest; when the original
 * closest point on a line is clipped but the segment crosses the cut, the
 * retained subsegment is tested against the same threshold instead of masking
 * the whole crossing line. Shared by edge and curve pick paths.
 */
export function raycastLine(
    lines: readonly THREE.Line[],
    raycaster: THREE.Raycaster,
    ndc: { x: number; y: number },
    camera: THREE.Camera,
    threshold = 0.05,
    filter?: EdgePickFilter
): LinePickHit | undefined {
    raycaster.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), camera);
    raycaster.params.Line = { threshold };
    const intersects = raycaster.intersectObjects([...lines], false);
    if (intersects.length === 0) {
        return undefined;
    }
    if (filter === undefined) {
        const first = intersects[0];
        return {
            line: first.object as THREE.Line,
            distance: first.distance,
            point: first.point
        };
    }
    let best: { order: number; line: THREE.Line; distance: number; point: THREE.Vector3 } | undefined;
    const startWorld = new THREE.Vector3();
    const endWorld = new THREE.Vector3();
    const clippedStart = new THREE.Vector3();
    const clippedEnd = new THREE.Vector3();
    const rayPoint = new THREE.Vector3();
    const segmentPoint = new THREE.Vector3();
    const thresholdSq = threshold * threshold;
    for (let order = 0; order < intersects.length; order++) {
        const intersection = intersects[order];
        const line = intersection.object as THREE.Line;
        const originalPoint = intersection.point;
        if (!isFinitePickPoint(originalPoint)) {
            continue;
        }
        let candidateDistance: number | undefined;
        let candidatePoint: THREE.Vector3 | undefined;
        if (filter.acceptsPoint(originalPoint)) {
            const distance = Number.isFinite(intersection.distance)
                ? intersection.distance
                : raycaster.ray.origin.distanceTo(originalPoint);
            const nearOk = !Number.isFinite(raycaster.near) || distance >= raycaster.near;
            const farOk = !Number.isFinite(raycaster.far) || distance <= raycaster.far;
            if (Number.isFinite(distance) && distance >= 0 && nearOk && farOk) {
                candidateDistance = distance;
                candidatePoint = originalPoint;
            }
        } else if (
            filter.clipSegment !== undefined &&
            typeof intersection.index === 'number' &&
            Number.isFinite(thresholdSq) &&
            readLineSegmentWorld(line, intersection.index, startWorld, endWorld)
        ) {
            const clipped = filter.clipSegment(startWorld, endWorld);
            if (clipped !== undefined && isFinitePickPoint(clipped.start) && isFinitePickPoint(clipped.end)) {
                clippedStart.set(clipped.start.x, clipped.start.y, clipped.start.z);
                clippedEnd.set(clipped.end.x, clipped.end.y, clipped.end.z);
                const distanceSq = raycaster.ray.distanceSqToSegment(clippedStart, clippedEnd, rayPoint, segmentPoint);
                if (Number.isFinite(distanceSq) && distanceSq <= thresholdSq) {
                    const distance = raycaster.ray.origin.distanceTo(rayPoint);
                    const nearOk = !Number.isFinite(raycaster.near) || distance >= raycaster.near;
                    const farOk = !Number.isFinite(raycaster.far) || distance <= raycaster.far;
                    if (Number.isFinite(distance) && distance >= 0 && nearOk && farOk && isFinitePickPoint(segmentPoint)) {
                        candidateDistance = distance;
                        candidatePoint = segmentPoint;
                    }
                }
            }
        }
        if (candidateDistance === undefined || candidatePoint === undefined) {
            continue;
        }
        if (best === undefined || candidateDistance < best.distance || (candidateDistance === best.distance && order < best.order)) {
            best = {
                order,
                line,
                distance: candidateDistance,
                point: candidatePoint === segmentPoint ? candidatePoint.clone() : candidatePoint
            };
        }
    }
    if (best === undefined) {
        return undefined;
    }
    return { line: best.line, distance: best.distance, point: best.point };
}

function toEdgePickHit(object: THREE.Object3D): EdgePickHit | undefined {
    const data = object.userData as {
        solidId?: number;
        edgeId?: number;
        bodyId?: string;
        fingerprint?: EdgeFingerprint;
    };
    if (typeof data.solidId !== 'number' || typeof data.edgeId !== 'number') {
        return undefined;
    }
    return {
        solidId: data.solidId,
        edgeId: data.edgeId,
        bodyId: data.bodyId,
        line: object as THREE.Line,
        fingerprint: data.fingerprint
    };
}

/**
 * Raycast against the viewport edge lines and return the closest retained hit.
 *
 * ``lines`` is expected to be the array of per-edge lines built by
 * {@link buildEdgeLine}; each line's ``userData`` carries ``solidId``,
 * ``edgeId``, ``bodyId`` and the geometric fingerprint. The optional `filter`
 * keeps existing threshold call sites source compatible; omitting it runs the
 * original nearest-intersection path unchanged.
 */
export function raycastEdge(
    lines: readonly THREE.Line[],
    raycaster: THREE.Raycaster,
    ndc: { x: number; y: number },
    camera: THREE.Camera,
    threshold = 0.05,
    filter?: EdgePickFilter
): EdgePickHit | undefined {
    if (filter === undefined) {
        raycaster.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), camera);
        raycaster.params.Line = { threshold };
        const intersects = raycaster.intersectObjects([...lines], false);
        if (intersects.length === 0) {
            return undefined;
        }
        return toEdgePickHit(intersects[0].object);
    }
    const hit = raycastLine(lines, raycaster, ndc, camera, threshold, filter);
    if (hit === undefined) {
        return undefined;
    }
    return toEdgePickHit(hit.line);
}

/** Reusable highlighter that overlays a brighter, thicker line on the hovered edge. */
export class EdgeHighlighter {
    private readonly highlightLine: THREE.Line;
    private highlighted?: THREE.Line;

    constructor(color: THREE.Color) {
        const material = new THREE.LineBasicMaterial({
            color,
            transparent: true,
            opacity: 0.9,
            linewidth: 3,
            depthTest: false
        });
        this.highlightLine = new THREE.Line(new THREE.BufferGeometry(), material);
        this.highlightLine.name = 'cad-edge-highlight';
        this.highlightLine.visible = false;
        this.highlightLine.renderOrder = 1001;
    }

    /** Attach the highlight line to a parent (the model group). */
    attach(parent: THREE.Object3D): void {
        parent.add(this.highlightLine);
    }

    /** Detach and dispose resources. */
    dispose(): void {
        this.highlightLine.geometry.dispose();
        (this.highlightLine.material as THREE.Material).dispose();
        this.highlightLine.removeFromParent();
    }

    /** Highlight the given source line. */
    highlight(line: THREE.Line): void {
        if (this.highlighted === line) {
            return;
        }
        this.highlighted = line;
        this.highlightLine.geometry.dispose();
        this.highlightLine.geometry = line.geometry.clone();
        this.highlightLine.matrix.copy(line.matrixWorld);
        this.highlightLine.matrixAutoUpdate = false;
        this.highlightLine.visible = true;
    }

    /** Clear the highlight. */
    clear(): void {
        this.highlighted = undefined;
        this.highlightLine.visible = false;
    }

    /** Keep the edge overlay clipped like the rendered section edge lines. */
    setClippingPlanes(planes: readonly THREE.Plane[] | null): void {
        const material = this.highlightLine.material as THREE.LineBasicMaterial;
        material.clippingPlanes = planes === null ? null : [...planes];
        material.needsUpdate = true;
    }

    /** True when an edge is currently highlighted. */
    get isActive(): boolean {
        return this.highlighted !== undefined;
    }
}

// *****************************************************************************
// Drawing-dimension viewport pick (drawing dimensions).
//
// A backend projected-edge → TopologyRef map is not available, so this path
// exist (HLR output carries no source identity, by design). Instead, the
// Drawing Sheet dimension tool reuses this viewport's edge picker: each
// clicked edge yields its geometric fingerprint as a `TopologyRef` target
// (one edge for radius/diameter, two for distance). The helpers below are
// pure so the pick → targets assembly is unit-testable; the broker beneath
// them is the only cross-widget channel between the Drawing Sheet widget
// (requests picks, accumulates targets, commits via `addDimension`) and the
// CAD viewport widget (edge-pick mode, hover highlight, Cancel).
// *****************************************************************************

/** Number of edge targets a dimension kind needs. */
export function drawingDimensionTargetsNeeded(kind: DrawingDimensionKind): 1 | 2 {
    return kind === 'distance' ? 2 : 1;
}

/** Result of accumulating one more picked edge into a dimension's targets. */
export interface DrawingDimensionTargetState {
    readonly targets: TopologyRef[];
    readonly complete: boolean;
}

function sameFingerprint(a: TopologyRef['fingerprint'], b: TopologyRef['fingerprint']): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Accumulate one viewport edge pick into a dimension's targets.
 *
 * Invalid (non-edge or malformed) refs are dropped, previously accumulated
 * invalid entries are filtered, exact-duplicate fingerprints are ignored (a
 * distance from an edge to itself is degenerate), and the list is capped at
 * the kind's arity. `complete` turns true exactly when the kind's target
 * count is reached.
 */
export function appendDrawingDimensionTarget(
    existing: readonly TopologyRef[],
    next: TopologyRef,
    kind: DrawingDimensionKind
): DrawingDimensionTargetState {
    const needed = drawingDimensionTargetsNeeded(kind);
    const kept = existing.filter((ref) => ref.kind === 'edge' && validateTopologyRef(ref).valid).slice(0, needed);
    if (next.kind !== 'edge' || validateTopologyRef(next).valid !== true) {
        return { targets: [...kept], complete: kept.length >= needed };
    }
    const duplicate = kept.some((ref) => sameFingerprint(ref.fingerprint, next.fingerprint));
    const extended = (duplicate ? kept : [...kept, next]).slice(0, needed);
    return { targets: [...extended], complete: extended.length >= needed };
}

/** Cross-widget request: the Drawing Sheet dimension tool asks the 3D viewport for edge picks. */
export interface DrawingDimensionPickRequest {
    readonly kind: DrawingDimensionKind;
}

let activeDrawingDimensionPickRequest: DrawingDimensionPickRequest | undefined;
const drawingDimensionPickRequestListeners = new Set<(request: DrawingDimensionPickRequest | undefined) => void>();
const drawingDimensionEdgeHitListeners = new Set<(ref: TopologyRef) => void>();

function notifyDrawingDimensionPickRequest(): void {
    for (const listener of [...drawingDimensionPickRequestListeners]) {
        listener(activeDrawingDimensionPickRequest);
    }
}

/**
 * Enter viewport edge-pick mode for a drawing dimension.
 *
 * Notifies the CAD viewport widget (banner + hover highlight + Cancel);
 * each clicked edge is published back through
 * {@link publishDrawingDimensionEdgeHit}. The mode stays active across
 * picks (distance needs two) until {@link cancelDrawingDimensionPick}.
 */
export function requestDrawingDimensionPick(request: DrawingDimensionPickRequest): void {
    activeDrawingDimensionPickRequest = { kind: request.kind };
    notifyDrawingDimensionPickRequest();
}

/**
 * Leave viewport edge-pick mode.
 *
 * Called by the Drawing Sheet widget after committing the dimension (or on
 * user cancel) and by the viewport's own Cancel affordances; a no-op when
 * no request is active. The viewport exits its pick mode on notification.
 */
export function cancelDrawingDimensionPick(): void {
    if (activeDrawingDimensionPickRequest === undefined) {
        return;
    }
    activeDrawingDimensionPickRequest = undefined;
    notifyDrawingDimensionPickRequest();
}

/** The active drawing-dimension pick request, if any. */
export function getDrawingDimensionPickRequest(): DrawingDimensionPickRequest | undefined {
    return activeDrawingDimensionPickRequest;
}

/** Subscribe to pick-request changes; returns an unsubscribe function. */
export function onDrawingDimensionPickRequest(listener: (request: DrawingDimensionPickRequest | undefined) => void): () => void {
    drawingDimensionPickRequestListeners.add(listener);
    return () => {
        drawingDimensionPickRequestListeners.delete(listener);
    };
}

/**
 * Publish one picked edge's `TopologyRef` to the Drawing Sheet widget.
 *
 * The viewport builds the ref with {@link buildEdgeTopologyRef} (fingerprint
 * identity, guarded against missing fingerprints at the call site) and stays
 * in pick mode; the sheet accumulates and commits.
 */
export function publishDrawingDimensionEdgeHit(ref: TopologyRef): void {
    for (const listener of [...drawingDimensionEdgeHitListeners]) {
        listener(ref);
    }
}

/** Subscribe to picked-edge hits; returns an unsubscribe function. */
export function onDrawingDimensionEdgeHit(listener: (ref: TopologyRef) => void): () => void {
    drawingDimensionEdgeHitListeners.add(listener);
    return () => {
        drawingDimensionEdgeHitListeners.delete(listener);
    };
}
