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

import type URI from '@theia/core/lib/common/uri';

export interface NativeSeriesQuantity {
    /** Cross-source identity including association, physical dimensions, units and component count. */
    id: string;
    label: string;
    unit: string;
}

export interface NativeSeriesRegion {
    id: string;
    label: string;
}

export interface NativeSeriesStep {
    id: string;
    value: number;
    fields: readonly { regionId: string; quantityId: string; ref: string }[];
}

/** The provider keeps frame references scoped to the selected attempt and owns conversion. */
export interface NativeFieldSeriesSource {
    label: string;
    timeUnit: string;
    steps: readonly NativeSeriesStep[];
    regions: readonly NativeSeriesRegion[];
    quantities: readonly NativeSeriesQuantity[];
    initialQuantityId: string;
    loadFrame(refs: readonly string[]): Promise<{ uri: URI; arrayName: string; orderedMeshId?: string }>;
}

export interface NativeSeriesSelection {
    timeId: string;
    quantityId?: string;
    /** Optional display component and world-coordinate clip for the first loaded frame. */
    component?: number;
    clip?: { axis: import('../viewer-core/clip-plane').ClipAxis; coordinate: number; invert: boolean };
    /** Initial visibility; unknown ids are ignored and an empty intersection falls back to the first region. */
    regionIds?: readonly string[];
}

/** How a derived overlay is drawn: a translucent surface or colored polylines. */
export type NativeSeriesDerivedOverlayMode = 'surface' | 'lines';

/** Exact frame a derived overlay belongs to; a mismatch hides it as stale. */
export interface NativeSeriesDerivedOverlayFrame {
    timeId: string;
    quantityId?: string;
    regionId?: string;
}

/**
 * Host-supplied derived geometry rendered beside ordinary playback.
 *
 * The widget owns loading, clipping, visibility, and stale-result rejection;
 * the host owns generation, naming, and persistence. The artifact is a
 * PolyData VTP with a point scalar array named `arrayName`.
 */
export interface NativeSeriesDerivedOverlay {
    /** Stable request identity; completing a different id is discarded. */
    id: string;
    label: string;
    uri: URI;
    mode: NativeSeriesDerivedOverlayMode;
    /** Point array used for per-vertex color. */
    arrayName: string;
    /** Unit of the color array, shown by the derived legend. */
    unit: string;
    /** Legend heading; the host adds units. */
    legendTitle?: string;
    colormap?: string;
    range?: readonly [number, number];
    frame?: NativeSeriesDerivedOverlayFrame;
    /** Optional seed markers in metres, drawn before the trajectories. */
    seeds?: readonly (readonly [number, number, number])[];
}

/** Snapshot of the active derived overlay for host UI. */
export interface NativeSeriesDerivedOverlayState {
    status: 'idle' | 'loading' | 'ready' | 'error' | 'stale';
    overlay?: {
        id: string;
        label: string;
        mode: NativeSeriesDerivedOverlayMode;
        arrayName: string;
        unit: string;
        legendTitle?: string;
        range?: readonly [number, number];
    };
    notice?: string;
}

/**
 * True when an overlay belongs to the displayed step, quantity, and a visible
 * region. Overlays without a frame stay visible (host-managed lifetime).
 */
export function seriesDerivedOverlayMatches(
    overlay: Pick<NativeSeriesDerivedOverlay, 'frame'>,
    timeId: string,
    quantityId: string,
    visible: ReadonlySet<string>
): boolean {
    const frame = overlay.frame;
    if (!frame) {
        return true;
    }
    return (
        frame.timeId === timeId &&
        (frame.quantityId === undefined || frame.quantityId === quantityId) &&
        (frame.regionId === undefined || visible.has(frame.regionId))
    );
}

/** One successful canvas pick while placement is armed. Positions are in rendered scene space (metres). */
export interface NativeSeriesPlacementHit {
    timeId: string;
    quantityId: string;
    regionId: string;
    position: [number, number, number];
    /** Unit plane normal used for the pick and subsequent offsets. */
    normal?: [number, number, number];
    /** Whether this is a new canvas pick or a committed plane-offset adjustment. */
    reason?: 'pick' | 'offset';
}

/** Point/plane placement session owned by the host; `onPick` runs once per accepted canvas click. */
export interface NativeSeriesPlacement {
    mode: 'point' | 'plane';
    regionId: string;
    /** Optional host adjustment of the picked normal, before placement and offsets. */
    planeNormal?(normal: [number, number, number]): [number, number, number];
    onPick(hit: NativeSeriesPlacementHit): void;
}

export function canPickSeriesFrame(
    frame: { revision: number; regions: readonly string[] } | undefined,
    revision: number,
    regionId: string
): boolean {
    return frame?.revision === revision && frame.regions.length === 1 && frame.regions[0] === regionId;
}

/** Prior visibility carried across `setSource` calls. */
export interface NativeSeriesVisibility {
    regions: readonly NativeSeriesRegion[];
    visible: ReadonlySet<string>;
}

/** Symmetric slider limits for the plane-placement offset, in metres. */
export interface NativeSeriesPlacementOffsetRange {
    readonly min: number;
    readonly max: number;
    readonly step: number;
}

/** The offset slider spans this fraction of the dataset diagonal in each direction. */
export const PLACEMENT_OFFSET_RANGE_FRACTION = 0.25;
/** Slider granularity as a fraction of the dataset diagonal. */
export const PLACEMENT_OFFSET_STEP_DIVISOR = 200;
/** Smallest half-range when the dataset diagonal is zero, negative, or not finite (metres). */
export const PLACEMENT_OFFSET_MIN_RANGE = 1e-3;
/** Smallest slider step regardless of dataset size (metres). */
export const PLACEMENT_OFFSET_MIN_STEP = 1e-5;

/**
 * Derive symmetric offset-slider limits from a dataset diagonal. Degenerate or
 * non-finite diagonals fall back to a small positive range so the native range
 * input always has a valid `min < max` span and a positive step.
 */
export function placementOffsetRange(diagonal: number | undefined): NativeSeriesPlacementOffsetRange {
    const measurable = diagonal !== undefined && Number.isFinite(diagonal) && diagonal > 0;
    const half = measurable ? Math.max(diagonal * PLACEMENT_OFFSET_RANGE_FRACTION, PLACEMENT_OFFSET_MIN_RANGE) : PLACEMENT_OFFSET_MIN_RANGE;
    const step = measurable ? Math.max(diagonal / PLACEMENT_OFFSET_STEP_DIVISOR, PLACEMENT_OFFSET_MIN_STEP) : PLACEMENT_OFFSET_MIN_STEP;
    return { min: -half, max: half, step };
}

/** Clamp a requested offset to the slider range; non-finite requests are rejected with `undefined`. */
export function clampPlacementOffset(offset: number, range: NativeSeriesPlacementOffsetRange): number | undefined {
    if (!Number.isFinite(offset)) {
        return undefined;
    }
    return Math.min(range.max, Math.max(range.min, offset));
}

/**
 * Move a picked position along its normalized plane normal (`position + normal * offset`).
 * Negative offsets are valid; any non-finite input or result yields `undefined`.
 */
export function offsetPlacementPosition(
    position: readonly [number, number, number],
    normal: readonly [number, number, number],
    offset: number
): [number, number, number] | undefined {
    if (!Number.isFinite(offset) || !position.every(Number.isFinite) || !normal.every(Number.isFinite)) {
        return undefined;
    }
    const result: [number, number, number] = [
        position[0] + normal[0] * offset,
        position[1] + normal[1] * offset,
        position[2] + normal[2] * offset
    ];
    return result.every(Number.isFinite) ? result : undefined;
}

/**
 * Resolve the visible region set for a new source: an explicit `selection.regionIds`
 * wins (source order, unknown ids dropped, first region when nothing matches),
 * otherwise previously known regions keep their visibility and new regions show.
 */
export function resolveSeriesVisibility(
    regions: readonly NativeSeriesRegion[],
    previous?: NativeSeriesVisibility,
    selection?: Pick<NativeSeriesSelection, 'regionIds'>
): Set<string> {
    if (selection?.regionIds) {
        const requested = new Set(selection.regionIds);
        const selected = regions.filter(({ id }) => requested.has(id));
        return new Set((selected.length > 0 ? selected : regions.slice(0, 1)).map(({ id }) => id));
    }
    const known = new Set(previous?.regions.map(({ id }) => id) ?? []);
    const visible = new Set(regions.filter(({ id }) => !known.has(id) || previous?.visible.has(id)).map(({ id }) => id));
    if (!visible.size && regions.length) {
        visible.add(regions[0].id);
    }
    return visible;
}

export function seriesTimeSeconds(value: number, unit: string): number | undefined {
    const seconds = unit === 's' ? value : unit === 'h' ? value * 3600 : undefined;
    return seconds !== undefined && Number.isFinite(seconds) ? seconds : undefined;
}

export function findSeriesTime(source: NativeFieldSeriesSource, seconds: number): NativeSeriesStep | undefined {
    const matches = source.steps.filter((step) => seriesTimeSeconds(step.value, source.timeUnit) === seconds);
    return matches.length === 1 ? matches[0] : undefined;
}

/** Start the two views at their latest unambiguous common write, with a common quantity if present. */
export function alignSeriesComparison(
    left: NativeFieldSeriesSource,
    right: NativeFieldSeriesSource
): [NativeSeriesSelection, NativeSeriesSelection] | undefined {
    for (const step of [...left.steps].reverse()) {
        const seconds = seriesTimeSeconds(step.value, left.timeUnit);
        if (seconds === undefined || findSeriesTime(left, seconds) !== step) {
            continue;
        }
        const match = findSeriesTime(right, seconds);
        if (match) {
            const available = new Set(match.fields.map(({ quantityId }) => quantityId));
            const common = new Set(step.fields.map(({ quantityId }) => quantityId).filter((id) => available.has(id)));
            const quantityId = common.has(left.initialQuantityId) ? left.initialQuantityId : common.values().next().value;
            return [
                { timeId: step.id, quantityId: quantityId ?? step.fields[0]?.quantityId },
                { timeId: match.id, quantityId: quantityId ?? match.fields[0]?.quantityId }
            ];
        }
    }
    return undefined;
}

export function selectSeriesRegions(
    step: NativeSeriesStep,
    quantityId: string,
    visible: ReadonlySet<string>
): {
    refs: string[];
    missing: string[];
    shown: string[];
} {
    const byRegion = new Map(step.fields.filter((field) => field.quantityId === quantityId).map((field) => [field.regionId, field.ref]));
    const refs: string[] = [];
    const missing: string[] = [];
    const shown: string[] = [];
    for (const id of visible) {
        const ref = byRegion.get(id);
        if (ref === undefined) {
            missing.push(id);
        } else {
            refs.push(ref);
            shown.push(id);
        }
    }
    return { refs: refs.sort(), missing, shown };
}
