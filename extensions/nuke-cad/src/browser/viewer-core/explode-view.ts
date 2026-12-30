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
 * Explode-view math for the CAD viewport.
 *
 * Plan viewport-only translations. The default preserves radial layouts
 * when they separate the groups and uses their bounds to resolve crowding.
 * Picking continues to use world matrices and the mesh reuse pool is untouched.
 *
 * @module nuke-cad/browser/viewer-core
 */

/** World-space point (x, y, z) in model units. */
export type ExplodePoint3D = readonly [number, number, number];

/** Axis-aligned bounding box in model units. */
export interface ExplodeBoundingBox {
    readonly min: number[];
    readonly max: number[];
}

/** Per-solid input: positional solid index plus its approximated centroid. */
export interface ExplodeSolidCentroid {
    readonly solidId: number;
    readonly centroid: ExplodePoint3D;
}

/** Distance below which a direction is treated as degenerate (zero offset). */
export const EXPLODE_EPSILON = 1e-9;

// Initial radial travel. Crowded groups may need additional clearance.
export const EXPLODE_MAX_SPAN = 0.35;
const GROUP_CLEARANCE_FRACTION = 0.025;

// Centered groups (full-360 shells, nested parts) have no radial direction;
// they spread along Z over this fraction of the diagonal instead.
export const EXPLODE_CENTERED_SPAN = 1.2;

export function clampExplodeFactor(value: number): number {
    if (!Number.isFinite(value)) {
        return 0;
    }
    return Math.min(1, Math.max(0, value));
}

/**
 * Offset for one solid: `normalize(centroid - center) * diagonal * factor * EXPLODE_MAX_SPAN`.
 *
 * A centroid coinciding with the global center (or a zero/negative factor)
 * yields the zero vector — the solid simply does not move, which is the
 * correct behavior for a solid at the explode origin. A single centered solid
 * has nothing to separate from, so there is deliberately no fallback axis:
 * it stays at zero.
 */
export function explodeOffset(centroid: ExplodePoint3D, center: ExplodePoint3D, diagonal: number, factor: number): ExplodePoint3D {
    const dx = centroid[0] - center[0];
    const dy = centroid[1] - center[1];
    const dz = centroid[2] - center[2];
    const length = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (length < EXPLODE_EPSILON || !(diagonal > 0) || factor <= 0) {
        return [0, 0, 0];
    }
    const scale = (diagonal * clampExplodeFactor(factor) * EXPLODE_MAX_SPAN) / length;
    return [dx * scale, dy * scale, dz * scale];
}

/** Center and diagonal of an axis-aligned bounding box. */
export function explodeBoxCenterDiagonal(box: ExplodeBoundingBox): { center: ExplodePoint3D; diagonal: number } {
    const center: ExplodePoint3D = [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2];
    const diagonal = Math.sqrt((box.max[0] - box.min[0]) ** 2 + (box.max[1] - box.min[1]) ** 2 + (box.max[2] - box.min[2]) ** 2);
    return { center, diagonal };
}

/**
 * Plan the explode offsets for a whole model: solidId → world-space offset.
 *
 * With `factor` 0 the plan is all-zero (the assembled model) regardless of
 * inputs; callers can skip centroid computation entirely in that case.
 */
export function planExplodeOffsets(
    solids: readonly ExplodeSolidCentroid[],
    box: ExplodeBoundingBox,
    factor: number
): Map<number, ExplodePoint3D> {
    const offsets = new Map<number, ExplodePoint3D>();
    const clamped = clampExplodeFactor(factor);
    if (clamped <= 0) {
        for (const solid of solids) {
            offsets.set(solid.solidId, [0, 0, 0]);
        }
        return offsets;
    }
    const { center, diagonal } = explodeBoxCenterDiagonal(box);
    for (const solid of solids) {
        offsets.set(solid.solidId, explodeOffset(solid.centroid, center, diagonal, clamped));
    }
    return offsets;
}

/** One body/assembly-instance explode unit. */
export interface ExplodeGroupCentroid {
    /** Stable group id (instance id, body id, or `solid:<id>` fallback). */
    readonly id: string;
    readonly centroid: ExplodePoint3D;
    /** Union of all tessellated faces in the assembled unit. */
    readonly bounds?: ExplodeBoundingBox;
    /** Stable document order; centered groups use it for vertical stacking. */
    readonly order: number;
}

/** A unit world vector, or undefined for automatic separation. */
export type ExplodeDirection = ExplodePoint3D | undefined;

export function normalizeExplodeDirection([x, y, z]: ExplodePoint3D): ExplodeDirection {
    const length = Math.hypot(x, y, z);
    return Number.isFinite(length) && length > EXPLODE_EPSILON ? [x / length, y / length, z / length] : undefined;
}

export function sameExplodeDirection(a: ExplodeDirection, b: ExplodeDirection): boolean {
    return a === b || (a !== undefined && b !== undefined && a.every((v, i) => Math.abs(v - b[i]) < EXPLODE_EPSILON));
}

export function explodeDirectionLabel(direction: ExplodeDirection): string {
    if (!direction) return 'Auto';
    const axis = direction.findIndex((v) => v === 1);
    return axis >= 0 && direction.every((v, i) => i === axis || v === 0) ? 'XYZ'[axis] : 'Custom';
}

/** Compute group bounds and centroids together, once per tessellation. */
export function collectExplodeGroups(
    faces: readonly {
        readonly positions: Float32Array;
        readonly solidId: number;
        readonly instanceId?: string;
        readonly bodyId?: string;
    }[],
    order: ReadonlyMap<string, number>
): { groups: ExplodeGroupCentroid[]; solidGroup: Map<number, string> } {
    const entries = new Map<string, { sum: number[]; count: number; bounds: ExplodeBoundingBox }>();
    const solidGroup = new Map<number, string>();
    for (const face of faces) {
        const id = face.instanceId ?? face.bodyId ?? `solid:${face.solidId}`;
        solidGroup.set(face.solidId, id);
        let entry = entries.get(id);
        if (!entry) {
            entry = { sum: [0, 0, 0], count: 0, bounds: { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] } };
            entries.set(id, entry);
        }
        for (let i = 0; i < face.positions.length; i += 3) {
            for (let axis = 0; axis < 3; axis++) {
                const v = face.positions[i + axis];
                entry.sum[axis] += v;
                entry.bounds.min[axis] = Math.min(entry.bounds.min[axis], v);
                entry.bounds.max[axis] = Math.max(entry.bounds.max[axis], v);
            }
            entry.count++;
        }
    }
    const groups: ExplodeGroupCentroid[] = [];
    for (const [id, { sum, count, bounds }] of entries) {
        if (count > 0) groups.push({ id, bounds, order: order.get(id) ?? 0, centroid: [sum[0] / count, sum[1] / count, sum[2] / count] });
    }
    return { groups, solidGroup };
}

type BoundedGroup = ExplodeGroupCentroid & { readonly bounds: ExplodeBoundingBox };

/** Project each box onto a unit vector. Disjoint intervals imply disjoint geometry. */
function stackGroups(groups: readonly BoundedGroup[], axis: ExplodePoint3D, gap: number): Map<string, ExplodePoint3D> {
    const rows = [...groups]
        .sort((a, b) => a.order - b.order)
        .map(({ id, bounds }) => {
            let min = 0,
                max = 0;
            for (let i = 0; i < 3; i++) {
                const a = bounds.min[i] * axis[i],
                    b = bounds.max[i] * axis[i];
                min += Math.min(a, b);
                max += Math.max(a, b);
            }
            return { id, min, max };
        });
    // Centre the stack on its original projected span, independent of the model origin.
    let cursor = 0,
        low = Infinity,
        high = -Infinity;
    for (const { min, max } of rows) {
        low = Math.min(low, min);
        high = Math.max(high, max);
        cursor += max - min + gap;
    }
    cursor = (low + high - cursor + gap) / 2;
    const result = new Map<string, ExplodePoint3D>();
    for (const { id, min, max } of rows) {
        const distance = cursor - min;
        result.set(id, [axis[0] * distance, axis[1] * distance, axis[2] * distance]);
        cursor += max - min + gap;
    }
    return result;
}

const axes: readonly ExplodePoint3D[] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1]
];

/** Keep separated radial layouts intact. Check the end pose once, never per slider tick. */
function separateGroups(
    groups: readonly BoundedGroup[],
    radial: Map<string, ExplodePoint3D>,
    gap: number,
    centered: boolean
): Map<string, ExplodePoint3D> {
    const boxes = groups
        .map(({ id, bounds }) => {
            const offset = radial.get(id)!;
            return { id, min: bounds.min.map((v, i) => v + offset[i]), max: bounds.max.map((v, i) => v + offset[i]) };
        })
        .sort((a, b) => a.min[0] - b.min[0]);
    const crowded = boxes.some((a, i) => {
        for (let j = i + 1; j < boxes.length && boxes[j].min[0] < a.max[0] + gap; j++) {
            const b = boxes[j];
            if (a.min[1] < b.max[1] + gap && b.min[1] < a.max[1] + gap && a.min[2] < b.max[2] + gap && b.min[2] < a.max[2] + gap)
                return true;
        }
        return false;
    });
    if (!crowded) return radial;
    // Nested layers share a common bounding region. Use the thinnest combined
    // extent to keep the stack close to the assembled model.
    const widths = axes.map((_, i) => groups.reduce((total, g) => total + g.bounds.max[i] - g.bounds.min[i], 0));
    const nested = axes.every(
        (_, i) =>
            groups.reduce((m, g) => Math.max(m, g.bounds.min[i]), -Infinity) <=
            groups.reduce((m, g) => Math.min(m, g.bounds.max[i]), Infinity)
    );
    if (centered || nested) return stackGroups(groups, centered ? axes[2] : axes[widths.indexOf(Math.min(...widths))], gap);

    // In a sparse assembly retain the other two radial coordinates. Only
    // pairs with overlapping transverse extents constrain each other's travel.
    let bestSpan = Infinity;
    let best = radial;
    for (let axis = 0; axis < 3; axis++) {
        const u = (axis + 1) % 3,
            v = (axis + 2) % 3;
        boxes.sort((a, b) => a.min[axis] - b.min[axis]);
        const shifts = boxes.map(() => 0);
        let span = 0;
        for (let i = 0; i < boxes.length; i++) {
            const a = boxes[i];
            for (let j = i - 1; j >= 0; j--) {
                const b = boxes[j];
                if (b.max[u] + gap <= a.min[u] || a.max[u] + gap <= b.min[u] || b.max[v] + gap <= a.min[v] || a.max[v] + gap <= b.min[v])
                    continue;
                shifts[i] = Math.max(shifts[i], b.max[axis] + shifts[j] + gap - a.min[axis]);
            }
            span = Math.max(span, shifts[i]);
        }
        if (span >= bestSpan) continue;
        bestSpan = span;
        best = new Map();
        boxes.forEach(({ id }, i) => {
            const offset: [number, number, number] = [...radial.get(id)!];
            offset[axis] += shifts[i] - span / 2;
            best.set(id, offset);
        });
    }
    return best;
}

/** Always interpolate from assembled to one deterministic, fully separated end pose. */
export function planGroupedExplodeOffsets(
    groups: readonly ExplodeGroupCentroid[],
    box: ExplodeBoundingBox,
    factor: number,
    direction?: ExplodePoint3D
): Map<string, ExplodePoint3D> {
    const clamped = clampExplodeFactor(factor);
    const { center, diagonal } = explodeBoxCenterDiagonal(box);
    if (!clamped || !(diagonal > 0) || groups.length < 2) return new Map(groups.map((g) => [g.id, [0, 0, 0]]));
    let offsets = new Map<string, ExplodePoint3D>();
    const centered = groups
        .filter((g) => Math.hypot(g.centroid[0] - center[0], g.centroid[1] - center[1], g.centroid[2] - center[2]) < EXPLODE_EPSILON)
        .sort((a, b) => a.order - b.order);
    for (const g of groups) offsets.set(g.id, explodeOffset(g.centroid, center, diagonal, 1));
    const spacing = centered.length > 1 ? (diagonal * EXPLODE_CENTERED_SPAN) / (centered.length - 1) : 0;
    centered.forEach((group, rank) => offsets.set(group.id, [0, 0, (rank - (centered.length - 1) / 2) * spacing]));
    if (groups.every((g): g is BoundedGroup => g.bounds !== undefined)) {
        const gap = diagonal * GROUP_CLEARANCE_FRACTION;
        const axis = direction && normalizeExplodeDirection(direction);
        offsets = axis ? stackGroups(groups, axis, gap) : separateGroups(groups, offsets, gap, centered.length === groups.length);
    }
    if (clamped !== 1) {
        for (const [id, [x, y, z]] of offsets) {
            offsets.set(id, [x * clamped, y * clamped, z * clamped]);
        }
    }
    return offsets;
}
