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
 * Pure world-space section geometry for CAD picking.
 *
 * The rendered section plane clips points with signed distance < 0. Picking
 * uses the same plane and scale-aware tolerance from `viewer-core/section-plane`
 * so the exposed geometry, edges, vertices, curve segments and box bounds agree
 * with what the section displays. All coordinates here are world coordinates
 * (after occurrence and explode transforms).
 *
 * Segment clipping reports cut endpoints separately (`startCut`/`endCut`) so
 * callers can use them for hit testing and bounds without ever turning them
 * into selectable topological vertices. Vertex picking must filter the source
 * vertex buffer with {@link isPointRetained} instead of using clipped segment
 * endpoints.
 *
 * @module nuke-cad/browser/widgets/cad-viewport
 */

import {
    clampSectionFraction,
    sectionDistanceTolerance,
    sectionPlaneFromBox,
    sectionPointRetained,
    type SectionBoundingBox,
    type SectionPlane,
    type SectionState
} from '../../viewer-core/section-plane';

/** World-space point as an XYZ tuple. */
export type SectionPoint3 = readonly [number, number, number];

/** Mutable world-space axis-aligned bounds, usable as a reusable `out` sink. */
export interface SectionBounds {
    min: [number, number, number];
    max: [number, number, number];
}

/** The current section plane plus the scene's signed-distance tolerance. */
export interface SectionClip {
    readonly plane: SectionPlane;
    readonly tolerance: number;
}

/** A world-space segment clipped to the retained half-space. */
export interface RetainedSegment {
    start: [number, number, number];
    end: [number, number, number];
    /** True when `start` is an intersection on the cut plane, not a source vertex. */
    startCut: boolean;
    /** True when `end` is an intersection on the cut plane, not a source vertex. */
    endCut: boolean;
    /** True when either endpoint was clipped by the section. */
    clipped: boolean;
}

/** Structural point shape shared with pickers and Three.js vectors. */
export interface SectionPointLike {
    readonly x: number;
    readonly y: number;
    readonly z: number;
}

/** Structural segment shape returned to filtered line pickers. */
export interface SectionSegmentLike {
    readonly start: SectionPointLike;
    readonly end: SectionPointLike;
}

/**
 * World-space hit filter for pickers and screen-space pick loops.
 *
 * `acceptsPoint` is the retained-point predicate; `clipSegment` is the
 * retained subsegment (for crossing lines) that pickers use when the closest
 * point on the original line is clipped.
 */
export interface SectionHitFilter {
    readonly clip: SectionClip;
    readonly acceptsPoint: (point: SectionPointLike) => boolean;
    readonly clipSegment: (start: SectionPointLike, end: SectionPointLike) => SectionSegmentLike | undefined;
}

/** Relation of a world-space AABB to the retained half-space. */
export type SectionBoundsRelation = 'retained' | 'straddling' | 'clipped';

const DEFAULT_TOLERANCE = 0;

function toleranceOf(clip: SectionClip): number {
    return Number.isFinite(clip.tolerance) ? Math.max(0, clip.tolerance) : DEFAULT_TOLERANCE;
}

/** Construct a reusable clip from one plane and scale-aware tolerance. */
export function createSectionClip(plane: SectionPlane, tolerance: number): SectionClip {
    return {
        plane,
        tolerance: Number.isFinite(tolerance) ? Math.max(0, tolerance) : DEFAULT_TOLERANCE
    };
}

/**
 * Derive the clip exactly as `computeSectionPlanes` draws it: the plane from
 * `sectionPlaneFromBox` against the tessellation bounding box plus the
 * scene-scale tolerance. Returns undefined when no section is active.
 */
export function sectionClipFromState(section: SectionState | undefined, box: SectionBoundingBox): SectionClip | undefined {
    if (section === undefined) {
        return undefined;
    }
    return {
        plane: sectionPlaneFromBox(section, box),
        tolerance: sectionDistanceTolerance(box)
    };
}

/**
 * Stable cache invalidation key for the current section and model box.
 *
 * Changes for section on/off, axis, flip, fraction and rebuilds that change the
 * tessellation bounding box; pair with a pose key when caching retained bounds.
 */
export function sectionClipKey(section: SectionState | undefined, box: SectionBoundingBox | undefined): string {
    if (section === undefined) {
        return 'off';
    }
    const bounds = box === undefined ? 'no-bounds' : `${box.min.join(',')}|${box.max.join(',')}`;
    return `${section.axis}|${section.flip ? 'flip' : 'keep'}|${clampSectionFraction(section.fraction)}|${bounds}`;
}

/** True when a finite world point lies in the retained half-space. */
export function isPointRetained(clip: SectionClip, x: number, y: number, z: number): boolean {
    return sectionPointRetained(clip.plane, toleranceOf(clip), x, y, z);
}

/** Create an empty bounds sink for one retained-geometry scan. */
export function emptySectionBounds(): SectionBounds {
    return { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
}

/** Rewind a bounds sink to empty without allocating. */
export function resetSectionBounds(bounds: SectionBounds): void {
    bounds.min[0] = Infinity;
    bounds.min[1] = Infinity;
    bounds.min[2] = Infinity;
    bounds.max[0] = -Infinity;
    bounds.max[1] = -Infinity;
    bounds.max[2] = -Infinity;
}

/** Create a reusable segment result for `clipSectionSegment`. */
export function createRetainedSegment(): RetainedSegment {
    return {
        start: [0, 0, 0],
        end: [0, 0, 0],
        startCut: false,
        endCut: false,
        clipped: false
    };
}

function expandPoint(bounds: SectionBounds, x: number, y: number, z: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        return;
    }
    if (x < bounds.min[0]) {
        bounds.min[0] = x;
    }
    if (y < bounds.min[1]) {
        bounds.min[1] = y;
    }
    if (z < bounds.min[2]) {
        bounds.min[2] = z;
    }
    if (x > bounds.max[0]) {
        bounds.max[0] = x;
    }
    if (y > bounds.max[1]) {
        bounds.max[1] = y;
    }
    if (z > bounds.max[2]) {
        bounds.max[2] = z;
    }
}

/**
 * Clip a world-space segment to the retained half-space.
 *
 * Both endpoints retained returns the original endpoints (`clipped: false`).
 * Both endpoints clipped returns undefined. A straddling segment returns the
 * retained subsegment up to the true cut plane; an interior cut endpoint has
 * `startCut`/`endCut = true`. The cut point is for line testing/bounds only
 * and is never a selectable topological vertex.
 */
export function clipSectionSegment(
    clip: SectionClip,
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    out?: RetainedSegment
): RetainedSegment | undefined {
    if (
        !Number.isFinite(ax) ||
        !Number.isFinite(ay) ||
        !Number.isFinite(az) ||
        !Number.isFinite(bx) ||
        !Number.isFinite(by) ||
        !Number.isFinite(bz)
    ) {
        return undefined;
    }
    const dA = clip.plane.normal[0] * ax + clip.plane.normal[1] * ay + clip.plane.normal[2] * az + clip.plane.constant;
    const dB = clip.plane.normal[0] * bx + clip.plane.normal[1] * by + clip.plane.normal[2] * bz + clip.plane.constant;
    if (!Number.isFinite(dA) || !Number.isFinite(dB)) {
        return undefined;
    }
    const margin = toleranceOf(clip);
    const aRetained = dA >= -margin;
    const bRetained = dB >= -margin;
    if (!aRetained && !bRetained) {
        return undefined;
    }
    const segment = out ?? createRetainedSegment();
    if (aRetained && bRetained) {
        segment.start[0] = ax;
        segment.start[1] = ay;
        segment.start[2] = az;
        segment.end[0] = bx;
        segment.end[1] = by;
        segment.end[2] = bz;
        segment.startCut = false;
        segment.endCut = false;
        segment.clipped = false;
        return segment;
    }
    segment.clipped = true;
    if (aRetained) {
        segment.start[0] = ax;
        segment.start[1] = ay;
        segment.start[2] = az;
        segment.startCut = false;
        if (dA <= 0) {
            segment.end[0] = ax;
            segment.end[1] = ay;
            segment.end[2] = az;
            segment.endCut = false;
        } else {
            const t = dA / (dA - dB);
            segment.end[0] = ax + (bx - ax) * t;
            segment.end[1] = ay + (by - ay) * t;
            segment.end[2] = az + (bz - az) * t;
            segment.endCut = true;
        }
        return segment;
    }
    segment.end[0] = bx;
    segment.end[1] = by;
    segment.end[2] = bz;
    segment.endCut = false;
    if (dB <= 0) {
        segment.start[0] = bx;
        segment.start[1] = by;
        segment.start[2] = bz;
        segment.startCut = false;
    } else {
        const t = dA / (dA - dB);
        segment.start[0] = ax + (bx - ax) * t;
        segment.start[1] = ay + (by - ay) * t;
        segment.start[2] = az + (bz - az) * t;
        segment.startCut = true;
    }
    return segment;
}

function expandEdgeCrossing(
    bounds: SectionBounds,
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    dA: number,
    dB: number,
    aRetained: boolean,
    bRetained: boolean
): void {
    if (aRetained === bRetained) {
        return;
    }
    if (aRetained) {
        if (dA > 0) {
            const t = dA / (dA - dB);
            expandPoint(bounds, ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t);
        }
        return;
    }
    if (dB > 0) {
        const t = dA / (dA - dB);
        expandPoint(bounds, ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t);
    }
}

function expandRetainedTriangle(
    clip: SectionClip,
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    cx: number,
    cy: number,
    cz: number,
    bounds: SectionBounds
): boolean {
    if (
        !Number.isFinite(ax) ||
        !Number.isFinite(ay) ||
        !Number.isFinite(az) ||
        !Number.isFinite(bx) ||
        !Number.isFinite(by) ||
        !Number.isFinite(bz) ||
        !Number.isFinite(cx) ||
        !Number.isFinite(cy) ||
        !Number.isFinite(cz)
    ) {
        return false;
    }
    const normal = clip.plane.normal;
    const constant = clip.plane.constant;
    const dA = normal[0] * ax + normal[1] * ay + normal[2] * az + constant;
    const dB = normal[0] * bx + normal[1] * by + normal[2] * bz + constant;
    const dC = normal[0] * cx + normal[1] * cy + normal[2] * cz + constant;
    if (!Number.isFinite(dA) || !Number.isFinite(dB) || !Number.isFinite(dC)) {
        return false;
    }
    const margin = toleranceOf(clip);
    const aRetained = dA >= -margin;
    const bRetained = dB >= -margin;
    const cRetained = dC >= -margin;
    if (!aRetained && !bRetained && !cRetained) {
        return false;
    }
    if (aRetained) {
        expandPoint(bounds, ax, ay, az);
    }
    if (bRetained) {
        expandPoint(bounds, bx, by, bz);
    }
    if (cRetained) {
        expandPoint(bounds, cx, cy, cz);
    }
    expandEdgeCrossing(bounds, ax, ay, az, bx, by, bz, dA, dB, aRetained, bRetained);
    expandEdgeCrossing(bounds, bx, by, bz, cx, cy, cz, dB, dC, bRetained, cRetained);
    expandEdgeCrossing(bounds, cx, cy, cz, ax, ay, az, dC, dA, cRetained, aRetained);
    return true;
}

/**
 * World-space bounds of the retained part of one triangle.
 *
 * Retained vertices plus cut intersections on retained/clipped edges define
 * the retained polygon; its AABB is accumulated. Returns undefined when the
 * triangle is fully clipped or non-finite. Reuses `out` when supplied.
 */
export function retainedTriangleBounds(
    clip: SectionClip,
    a: SectionPoint3,
    b: SectionPoint3,
    c: SectionPoint3,
    out?: SectionBounds
): SectionBounds | undefined {
    const bounds = out ?? emptySectionBounds();
    resetSectionBounds(bounds);
    const added = expandRetainedTriangle(clip, a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], bounds);
    return added ? bounds : undefined;
}

/**
 * Cheap plane-vs-world-AABB broad phase.
 *
 * `retained` means the whole box is on the retained side (including the
 * tolerance band), `clipped` means the whole box is strictly behind it, and
 * `straddling` requires triangle/segment refinement. Non-finite input reports
 * `straddling` so it is refined rather than culled. A thin box that crosses or
 * touches the plane is never classified `clipped`.
 */
export function classifySectionBounds(clip: SectionClip, min: SectionPoint3, max: SectionPoint3): SectionBoundsRelation {
    if (
        !Number.isFinite(min[0]) ||
        !Number.isFinite(min[1]) ||
        !Number.isFinite(min[2]) ||
        !Number.isFinite(max[0]) ||
        !Number.isFinite(max[1]) ||
        !Number.isFinite(max[2])
    ) {
        return 'straddling';
    }
    const normal = clip.plane.normal;
    const constant = clip.plane.constant;
    if (!Number.isFinite(normal[0]) || !Number.isFinite(normal[1]) || !Number.isFinite(normal[2]) || !Number.isFinite(constant)) {
        return 'straddling';
    }
    let minSigned = constant;
    let maxSigned = constant;
    for (let axis = 0; axis < 3; axis++) {
        const lo = Math.min(min[axis], max[axis]);
        const hi = Math.max(min[axis], max[axis]);
        const component = normal[axis];
        if (component >= 0) {
            minSigned += component * lo;
            maxSigned += component * hi;
        } else {
            minSigned += component * hi;
            maxSigned += component * lo;
        }
    }
    if (!Number.isFinite(minSigned) || !Number.isFinite(maxSigned)) {
        return 'straddling';
    }
    const margin = toleranceOf(clip);
    if (maxSigned < -margin) {
        return 'clipped';
    }
    if (minSigned >= -margin) {
        return 'retained';
    }
    return 'straddling';
}

/**
 * World-space bounds of the retained portion of an indexed or non-indexed
 * triangle mesh. `positions` is the local XYZ buffer, `indices` the optional
 * index buffer, and `matrixWorld` a column-major 4x4 array (THREE.Matrix4's
 * `elements`) applying occurrence/explode transforms. Reuses `out` when given.
 */
export function retainedMeshBounds(
    clip: SectionClip,
    positions: ArrayLike<number>,
    indices?: ArrayLike<number> | null,
    matrixWorld?: ArrayLike<number>,
    out?: SectionBounds
): SectionBounds | undefined {
    const bounds = out ?? emptySectionBounds();
    resetSectionBounds(bounds);
    const vertexCount = Math.floor(positions.length / 3);
    if (vertexCount < 3) {
        return undefined;
    }
    const matrix = matrixWorld !== undefined && matrixWorld.length >= 16 ? matrixWorld : undefined;
    let any = false;
    const addTriangle = (ia: number, ib: number, ic: number): void => {
        if (!(ia >= 0 && ia < vertexCount && ib >= 0 && ib < vertexCount && ic >= 0 && ic < vertexCount)) {
            return;
        }
        const oa = ia * 3;
        const ob = ib * 3;
        const oc = ic * 3;
        let ax = positions[oa];
        let ay = positions[oa + 1];
        let az = positions[oa + 2];
        let bx = positions[ob];
        let by = positions[ob + 1];
        let bz = positions[ob + 2];
        let cx = positions[oc];
        let cy = positions[oc + 1];
        let cz = positions[oc + 2];
        if (matrix !== undefined) {
            const e0 = matrix[0];
            const e1 = matrix[1];
            const e2 = matrix[2];
            const e4 = matrix[4];
            const e5 = matrix[5];
            const e6 = matrix[6];
            const e8 = matrix[8];
            const e9 = matrix[9];
            const e10 = matrix[10];
            const e12 = matrix[12];
            const e13 = matrix[13];
            const e14 = matrix[14];
            const wax = e0 * ax + e4 * ay + e8 * az + e12;
            const way = e1 * ax + e5 * ay + e9 * az + e13;
            const waz = e2 * ax + e6 * ay + e10 * az + e14;
            const wbx = e0 * bx + e4 * by + e8 * bz + e12;
            const wby = e1 * bx + e5 * by + e9 * bz + e13;
            const wbz = e2 * bx + e6 * by + e10 * bz + e14;
            const wcx = e0 * cx + e4 * cy + e8 * cz + e12;
            const wcy = e1 * cx + e5 * cy + e9 * cz + e13;
            const wcz = e2 * cx + e6 * cy + e10 * cz + e14;
            ax = wax;
            ay = way;
            az = waz;
            bx = wbx;
            by = wby;
            bz = wbz;
            cx = wcx;
            cy = wcy;
            cz = wcz;
        }
        if (expandRetainedTriangle(clip, ax, ay, az, bx, by, bz, cx, cy, cz, bounds)) {
            any = true;
        }
    };
    if (indices !== undefined && indices !== null) {
        for (let i = 0; i + 2 < indices.length; i += 3) {
            addTriangle(indices[i], indices[i + 1], indices[i + 2]);
        }
    } else {
        for (let i = 0; i + 2 < vertexCount; i += 3) {
            addTriangle(i, i + 1, i + 2);
        }
    }
    return any ? bounds : undefined;
}

/**
 * World-space bounds of the retained portion of a polyline (tessellated
 * edges and curves). Every segment is clipped independently, so a curved edge
 * crossing the cut contributes retained vertices up to the plane intersection.
 * `matrixWorld` is column-major 4x4; `closed` also clips the last-to-first
 * segment. Reuses `out` when given.
 */
export function retainedPolylineBounds(
    clip: SectionClip,
    positions: ArrayLike<number>,
    matrixWorld?: ArrayLike<number>,
    closed = false,
    out?: SectionBounds
): SectionBounds | undefined {
    const bounds = out ?? emptySectionBounds();
    resetSectionBounds(bounds);
    const count = Math.floor(positions.length / 3);
    if (count < 1) {
        return undefined;
    }
    const matrix = matrixWorld !== undefined && matrixWorld.length >= 16 ? matrixWorld : undefined;
    const first: [number, number, number] = [0, 0, 0];
    const prev: [number, number, number] = [0, 0, 0];
    const cur: [number, number, number] = [0, 0, 0];
    const readPoint = (index: number, target: [number, number, number]): boolean => {
        const base = index * 3;
        let x = positions[base];
        let y = positions[base + 1];
        let z = positions[base + 2];
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
            return false;
        }
        if (matrix !== undefined) {
            const wx = matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12];
            const wy = matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13];
            const wz = matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14];
            x = wx;
            y = wy;
            z = wz;
        }
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
            return false;
        }
        target[0] = x;
        target[1] = y;
        target[2] = z;
        return true;
    };
    const scratch = createRetainedSegment();
    let any = false;
    let firstValid = readPoint(0, first);
    if (firstValid) {
        if (isPointRetained(clip, first[0], first[1], first[2])) {
            expandPoint(bounds, first[0], first[1], first[2]);
            any = true;
        }
        prev[0] = first[0];
        prev[1] = first[1];
        prev[2] = first[2];
    }
    let prevValid = firstValid;
    for (let index = 1; index < count; index++) {
        const currentValid = readPoint(index, cur);
        if (currentValid) {
            if (isPointRetained(clip, cur[0], cur[1], cur[2])) {
                expandPoint(bounds, cur[0], cur[1], cur[2]);
                any = true;
            }
            if (prevValid) {
                const segment = clipSectionSegment(clip, prev[0], prev[1], prev[2], cur[0], cur[1], cur[2], scratch);
                if (segment !== undefined) {
                    expandPoint(bounds, segment.start[0], segment.start[1], segment.start[2]);
                    expandPoint(bounds, segment.end[0], segment.end[1], segment.end[2]);
                    any = true;
                }
            }
            prev[0] = cur[0];
            prev[1] = cur[1];
            prev[2] = cur[2];
        }
        prevValid = currentValid;
    }
    if (closed && count >= 2 && firstValid && prevValid) {
        const segment = clipSectionSegment(clip, prev[0], prev[1], prev[2], first[0], first[1], first[2], scratch);
        if (segment !== undefined) {
            expandPoint(bounds, segment.start[0], segment.start[1], segment.start[2]);
            expandPoint(bounds, segment.end[0], segment.end[1], segment.end[2]);
            any = true;
        }
    }
    return any ? bounds : undefined;
}

/** Create the structural hit filter consumed by face/edge pickers. */
export function createSectionHitFilter(clip: SectionClip): SectionHitFilter {
    return {
        clip,
        acceptsPoint: (point) => isPointRetained(clip, point.x, point.y, point.z),
        clipSegment: (start, end) => {
            const segment = clipSectionSegment(clip, start.x, start.y, start.z, end.x, end.y, end.z);
            if (segment === undefined) {
                return undefined;
            }
            return {
                start: { x: segment.start[0], y: segment.start[1], z: segment.start[2] },
                end: { x: segment.end[0], y: segment.end[1], z: segment.end[2] }
            };
        }
    };
}

interface RetainedBoundsCacheEntry {
    readonly geometry: unknown;
    readonly sectionKey: string;
    readonly poseKey: string;
    readonly bounds: SectionBounds | undefined;
}

/**
 * Per-owner cache of retained world bounds.
 *
 * An entry is reused only when geometry identity, section key and pose key
 * all match. Fully clipped geometry caches `undefined` as a hit so it is not
 * rescanned. Call `clear()` on section changes, rebuilds, explosion/transform
 * changes, or hidden-set changes; sharing geometry across assembly instances
 * is safe because entries are keyed by owner (the mesh/line object), not by
 * geometry alone.
 */
export class RetainedBoundsCache {
    private entries = new WeakMap<object, RetainedBoundsCacheEntry>();

    getOrCompute(
        owner: object,
        geometry: unknown,
        sectionKey: string,
        poseKey: string,
        compute: () => SectionBounds | undefined
    ): SectionBounds | undefined {
        const cached = this.entries.get(owner);
        if (cached !== undefined && cached.geometry === geometry && cached.sectionKey === sectionKey && cached.poseKey === poseKey) {
            return cached.bounds;
        }
        const bounds = compute();
        this.entries.set(owner, { geometry, sectionKey, poseKey, bounds });
        return bounds;
    }

    clear(): void {
        this.entries = new WeakMap<object, RetainedBoundsCacheEntry>();
    }
}
