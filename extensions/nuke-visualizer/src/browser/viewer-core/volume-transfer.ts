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

/**
 * Volume transfer function for the native raycast volume.
 *
 * Colors stay on the shared `ScalarMapping` pipeline (`mapScalar`, so
 * colormap, range, log scale, invert, and NaN behave exactly like the
 * surface/voxel paths); the transfer function only replaces the old
 * `opacity * intensity` alpha ramp with an editable 1D curve over display
 * intensity. `DEFAULT_OPACITY_STOPS` is the identity ramp, which keeps the
 * legacy MIP look byte-for-byte.
 *
 * Blend mode and shading live here as pure option types so settings,
 * persistence, and the raycast shader share one vocabulary. This module has
 * no three.js/DOM/Theia imports.
 */

import { mapScalar, normalizeToRange, type ScalarMapping } from './scalar-mapping';

/**
 * One opacity control point. `t` is display intensity in [0, 1]: the data
 * value mapped through `mapping.range` and log scaling (clamped), with
 * invert excluded — invert only flips the color ramp.
 */
export interface OpacityStop {
    readonly t: number;
    readonly alpha: number;
}

/** Hard cap on control points (settings editors should not exceed it). */
export const MAX_OPACITY_STOPS = 16;

/**
 * Identity ramp: alpha follows display intensity exactly, matching the
 * pre-transfer-function `opacity * t` behavior (including zero alpha at
 * exact-zero data).
 */
export const DEFAULT_OPACITY_STOPS: readonly OpacityStop[] = Object.freeze([
    Object.freeze({ t: 0, alpha: 0 }),
    Object.freeze({ t: 1, alpha: 1 })
]);

/**
 * How the raycast shader combines samples along a ray: `mip` keeps the
 * maximum sample, `minip` the minimum, `composite` accumulates front-to-back
 * alpha. Adding `minip` is additive for saved views (existing stored modes
 * keep their meaning; the default stays `mip`).
 */
export type VolumeBlendMode = 'mip' | 'minip' | 'composite';

/** Every blend mode, in settings-picker order. */
export const VOLUME_BLEND_MODES: readonly VolumeBlendMode[] = ['mip', 'minip', 'composite'];

/** Normalize a persisted blend-mode value; unknown values fall back to the legacy MIP look. Pure. */
export function normalizeVolumeBlendMode(value: unknown, fallback: VolumeBlendMode = 'mip'): VolumeBlendMode {
    return value === 'mip' || value === 'minip' || value === 'composite' ? value : fallback;
}

/**
 * Axis-aligned crop window in world coordinates (`min`/`max` per axis). The
 * raycast shader marches only inside the intersection of this window with its
 * clip window, so samples outside the crop never contribute. `undefined`
 * (the default everywhere) means the full grid extent.
 */
export interface VolumeCropBox {
    readonly min: readonly [number, number, number];
    readonly max: readonly [number, number, number];
}

/** Volume transfer function state shared by settings, widgets, and the LUT builder. */
export interface VolumeTransferOptions {
    readonly opacityStops: readonly OpacityStop[];
    readonly blendMode: VolumeBlendMode;
    readonly shade: boolean;
    /** Crop window for the smooth raycast; absent means the full grid extent. */
    readonly crop?: VolumeCropBox;
}

/**
 * Clamp one crop coordinate into `[lo, hi]`; a non-finite coordinate falls
 * back to the extent edge on its own side (`lo` for a min, `hi` for a max).
 */
function clampCropCoordinate(value: number, lo: number, hi: number, fallback: number): number {
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
        return Number.isFinite(value) ? value : fallback;
    }
    if (!Number.isFinite(value)) {
        return fallback;
    }
    const low = Math.min(lo, hi);
    const high = Math.max(lo, hi);
    return Math.min(high, Math.max(low, value));
}

/**
 * Normalize a crop box against a grid extent: each endpoint clamps into its
 * axis extent (swapped endpoints are tolerated by ordering each axis pair),
 * and an absent crop becomes the full extent. Non-finite extent axes pass
 * the crop coordinate through (or the other extent end) so a degenerate
 * extent never invents coordinates. Pure.
 */
export function normalizeVolumeCropBox(
    crop: VolumeCropBox | undefined | null,
    extentMin: readonly [number, number, number],
    extentMax: readonly [number, number, number]
): VolumeCropBox {
    const min: [number, number, number] = [0, 0, 0];
    const max: [number, number, number] = [0, 0, 0];
    for (let axis = 0; axis < 3; axis++) {
        const lo = Math.min(extentMin[axis], extentMax[axis]);
        const hi = Math.max(extentMin[axis], extentMax[axis]);
        const rawMin = crop ? crop.min[axis] : extentMin[axis];
        const rawMax = crop ? crop.max[axis] : extentMax[axis];
        const clampedMin = clampCropCoordinate(rawMin, lo, hi, lo);
        const clampedMax = clampCropCoordinate(rawMax, lo, hi, hi);
        min[axis] = Math.min(clampedMin, clampedMax);
        max[axis] = Math.max(clampedMin, clampedMax);
    }
    return { min, max };
}

/** True when a (normalized) crop covers the extent on every axis. Pure. */
export function volumeCropIsFull(
    crop: VolumeCropBox,
    extentMin: readonly [number, number, number],
    extentMax: readonly [number, number, number]
): boolean {
    const normalized = normalizeVolumeCropBox(crop, extentMin, extentMax);
    for (let axis = 0; axis < 3; axis++) {
        if (normalized.min[axis] !== Math.min(extentMin[axis], extentMax[axis])) {
            return false;
        }
        if (normalized.max[axis] !== Math.max(extentMin[axis], extentMax[axis])) {
            return false;
        }
    }
    return true;
}

/**
 * Intersection of two crop boxes; undefined when they are disjoint on any
 * axis (an empty window marches no samples). Pure.
 */
export function intersectVolumeCropBox(first: VolumeCropBox, second: VolumeCropBox): VolumeCropBox | undefined {
    const min: [number, number, number] = [0, 0, 0];
    const max: [number, number, number] = [0, 0, 0];
    for (let axis = 0; axis < 3; axis++) {
        min[axis] = Math.max(first.min[axis], second.min[axis]);
        max[axis] = Math.min(first.max[axis], second.max[axis]);
        if (min[axis] > max[axis]) {
            return undefined;
        }
    }
    return { min, max };
}

/** Default bin count for the display-intensity histogram behind the opacity editor. */
export const DEFAULT_VOLUME_HISTOGRAM_BINS = 32;

/** Hard cap on histogram bins (the settings editor bars stay readable). */
export const MAX_VOLUME_HISTOGRAM_BINS = 128;

/** Hard cap on values visited when binning (large grids are stride-sampled). */
export const MAX_VOLUME_HISTOGRAM_SAMPLES = 65536;

/** Display-intensity histogram over sampled volume values (see {@link computeVolumeOpacityHistogram}). */
export interface VolumeOpacityHistogram {
    readonly binCount: number;
    /** Counts per equal-width display-intensity bin (t in [0, 1]). */
    readonly bins: readonly number[];
    /** `binCount + 1` edges spanning [0, 1]. */
    readonly edges: readonly number[];
    /** Values actually visited (after stride sampling capped at the sample budget). */
    readonly sampledCount: number;
    /** Values in the source series the histogram was sampled from. */
    readonly totalCount: number;
    /** Visited values that placed into a bin (finite, and placeable under log scaling). */
    readonly finiteCount: number;
}

/** Normalize a histogram bin request to [1, {@link MAX_VOLUME_HISTOGRAM_BINS}]; garbage falls back. Pure. */
export function normalizeVolumeHistogramBins(value: unknown, fallback: number = DEFAULT_VOLUME_HISTOGRAM_BINS): number {
    const parsed = typeof value === 'number' ? value : parseInt(String(value), 10);
    if (!Number.isInteger(parsed) || parsed < 1) {
        return fallback;
    }
    return Math.min(parsed, MAX_VOLUME_HISTOGRAM_BINS);
}

/**
 * Bin volume values by display intensity (the opacity editor's x axis: the
 * value mapped through `mapping.range`/log, invert excluded — the same `t`
 * the LUT samples). Visit is stride-capped at `maxSamples` (default
 * {@link MAX_VOLUME_HISTOGRAM_SAMPLES}) so a large grid costs a bounded
 * scan; `totalCount` reports the full input length. Non-finite values and
 * values the log mapping cannot place (non-positive, or a non-positive
 * range) are visited but never binned, matching their zero LUT alpha.
 * Pure.
 */
export function computeVolumeOpacityHistogram(
    values: ArrayLike<number>,
    mapping: ScalarMapping,
    options: { readonly binCount?: number; readonly maxSamples?: number } = {}
): VolumeOpacityHistogram {
    const binCount = normalizeVolumeHistogramBins(options.binCount);
    const maxSamples =
        options.maxSamples !== undefined && Number.isFinite(options.maxSamples) && options.maxSamples > 0
            ? Math.floor(options.maxSamples)
            : MAX_VOLUME_HISTOGRAM_SAMPLES;
    const totalCount = values.length;
    const stride = totalCount > maxSamples ? Math.ceil(totalCount / maxSamples) : 1;
    const bins = new Array<number>(binCount).fill(0);
    const edges: number[] = [];
    for (let b = 0; b <= binCount; b++) {
        edges.push(b / binCount);
    }
    const logAvailable = !mapping.logScale || (mapping.range[0] > 0 && mapping.range[1] > 0);
    let sampledCount = 0;
    let finiteCount = 0;
    for (let i = 0; i < totalCount; i += stride) {
        sampledCount++;
        const value = values[i];
        if (!Number.isFinite(value) || !logAvailable || (mapping.logScale && value <= 0)) {
            continue;
        }
        finiteCount++;
        const t = displayIntensity(value, mapping);
        const index = Math.min(binCount - 1, Math.max(0, Math.floor(t * binCount)));
        bins[index]++;
    }
    return { binCount, bins, edges, sampledCount, totalCount, finiteCount };
}

/** Defaults preserve the existing boxes + MIP presentation. */
export const DEFAULT_VOLUME_TRANSFER: VolumeTransferOptions = Object.freeze({
    opacityStops: DEFAULT_OPACITY_STOPS,
    blendMode: 'mip',
    shade: false
});

/**
 * Merge one partial transfer edit into the current options, normalizing every
 * field the patch carries: opacity stops go through
 * {@link normalizeOpacityStops}, the blend mode through
 * {@link normalizeVolumeBlendMode} (unknown values keep the current mode),
 * and a crop box clamps into `extent` (when given) with a full-extent result
 * stored as undefined (the "no crop" state). Without an extent a crop box is
 * only endpoint-ordered against itself. Absent patch fields keep their
 * current values; a patch carrying no known field returns `current` itself.
 * Pure.
 */
export function applyVolumeTransferPatch(
    current: VolumeTransferOptions,
    patch: Partial<VolumeTransferOptions> | undefined | null,
    extent?: VolumeCropBox
): VolumeTransferOptions {
    if (!patch) {
        return current;
    }
    let { opacityStops, blendMode, shade, crop } = current;
    let changed = false;
    if (patch.opacityStops !== undefined) {
        opacityStops = Array.isArray(patch.opacityStops) ? normalizeOpacityStops(patch.opacityStops) : current.opacityStops;
        changed = true;
    }
    if (patch.blendMode !== undefined) {
        blendMode = normalizeVolumeBlendMode(patch.blendMode, current.blendMode);
        changed = true;
    }
    if (patch.shade !== undefined) {
        shade = typeof patch.shade === 'boolean' ? patch.shade : current.shade;
        changed = true;
    }
    if (patch.crop !== undefined) {
        changed = true;
        if (patch.crop && Array.isArray(patch.crop.min) && Array.isArray(patch.crop.max)) {
            const normalized = extent
                ? normalizeVolumeCropBox(patch.crop, extent.min, extent.max)
                : normalizeVolumeCropBox(patch.crop, patch.crop.min, patch.crop.max);
            crop = extent && volumeCropIsFull(normalized, extent.min, extent.max) ? undefined : normalized;
        } else {
            crop = current.crop;
        }
    }
    return changed ? { opacityStops, blendMode, shade, ...(crop ? { crop } : {}) } : current;
}

function clampUnit(value: number): number {
    return Math.min(1, Math.max(0, value));
}

/**
 * Normalize an editable stop list into a usable ramp:
 *
 * - non-finite `t` entries are dropped; `t` and `alpha` clamp to [0, 1]
 * - sorted ascending by `t` (stable, so equal positions keep input order)
 * - duplicate positions collapse to the later input stop
 * - more than {@link MAX_OPACITY_STOPS} points downsample evenly while
 *   keeping both endpoints
 * - an empty result falls back to {@link DEFAULT_OPACITY_STOPS}
 *
 * Always returns a fresh array; callers may mutate the result.
 */
export function normalizeOpacityStops(stops: readonly OpacityStop[]): OpacityStop[] {
    const cleaned: OpacityStop[] = [];
    for (const stop of stops) {
        if (!Number.isFinite(stop.t)) {
            continue;
        }
        cleaned.push({
            t: clampUnit(stop.t),
            alpha: Number.isFinite(stop.alpha) ? clampUnit(stop.alpha) : 0
        });
    }
    if (cleaned.length === 0) {
        return DEFAULT_OPACITY_STOPS.map((stop) => ({ t: stop.t, alpha: stop.alpha }));
    }
    cleaned.sort((a, b) => a.t - b.t);
    const deduped: OpacityStop[] = [];
    for (const stop of cleaned) {
        const previous = deduped[deduped.length - 1];
        if (previous && previous.t === stop.t) {
            deduped[deduped.length - 1] = stop;
        } else {
            deduped.push(stop);
        }
    }
    if (deduped.length <= MAX_OPACITY_STOPS) {
        return deduped;
    }
    const capped: OpacityStop[] = [];
    for (let i = 0; i < MAX_OPACITY_STOPS; i++) {
        const index = Math.round((i * (deduped.length - 1)) / (MAX_OPACITY_STOPS - 1));
        capped.push(deduped[index]);
    }
    return capped;
}

function sampleNormalizedOpacity(stops: readonly OpacityStop[], t: number): number {
    if (!Number.isFinite(t)) {
        return 0;
    }
    const clamped = clampUnit(t);
    const first = stops[0];
    if (clamped <= first.t) {
        return first.alpha;
    }
    const last = stops[stops.length - 1];
    if (clamped >= last.t) {
        return last.alpha;
    }
    for (let i = 1; i < stops.length; i++) {
        const next = stops[i];
        if (clamped <= next.t) {
            const previous = stops[i - 1];
            const span = next.t - previous.t;
            const local = span <= 0 ? 0 : (clamped - previous.t) / span;
            return previous.alpha + (next.alpha - previous.alpha) * local;
        }
    }
    return last.alpha;
}

/**
 * Sample the piecewise-linear opacity ramp at display intensity `t`.
 * Input is clamped to [0, 1]; values before the first / after the last
 * stop hold that stop's alpha. Stops are normalized defensively (sorted,
 * clamped, deduped), an empty list means {@link DEFAULT_OPACITY_STOPS},
 * and a non-finite `t` samples as fully transparent.
 */
export function sampleOpacity(stops: readonly OpacityStop[], t: number): number {
    return sampleNormalizedOpacity(normalizeOpacityStops(stops), t);
}

/**
 * Display intensity for a data value: the same range/log/positive rules as
 * `mapScalar`, deliberately NOT inverted (alpha follows data magnitude while
 * invert only flips the colormap direction).
 */
function displayIntensity(value: number, mapping: ScalarMapping): number {
    if (mapping.logScale) {
        const [min, max] = mapping.range;
        return min > 0 && max > 0 ? normalizeToRange(Math.log(value), [Math.log(min), Math.log(max)]) : 0;
    }
    return normalizeToRange(value, mapping.range);
}

/**
 * Build an RGBA lookup texture from a resolved `ScalarMapping` and a
 * transfer function. Color semantics are identical to `buildVolumeLut`
 * (`mapScalar`, so range/log/invert/NaN match the surface paths); alpha is
 * `sampleOpacity(t) * opacity` where `t` is the display intensity.
 *
 * Exact-zero data keeps zero alpha (collapsed empty cells stay invisible),
 * as do non-positive values under log scaling and non-finite data. `size`
 * defaults to the 256 entries the raycast shader expects; `opacity` is the
 * optional widget-level multiplier kept separate from the editable ramp.
 */
export function buildVolumeTransferLut(
    mapping: ScalarMapping,
    dataRange: readonly [number, number],
    options: VolumeTransferOptions,
    size = 256,
    opacity = 1
): Uint8Array<ArrayBuffer> {
    const entryCount = Number.isFinite(size) ? Math.max(1, Math.floor(size)) : 256;
    const lut = new Uint8Array(new ArrayBuffer(entryCount * 4));
    const stops = normalizeOpacityStops(options.opacityStops);
    const globalAlpha = Number.isFinite(opacity) ? clampUnit(opacity) : 1;
    const [dataMin, dataMax] = dataRange;
    const span = dataMax - dataMin;
    const logAvailable = !mapping.logScale || (mapping.range[0] > 0 && mapping.range[1] > 0);
    for (let i = 0; i < entryCount; i++) {
        const position = entryCount === 1 ? 0 : i / (entryCount - 1);
        const dataValue = Number.isFinite(span) && span > 0 ? dataMin + position * span : 0;
        const rgb = mapScalar(dataValue, mapping) ?? [0, 0, 0];
        const at = i * 4;
        lut[at] = Math.round(clampUnit(rgb[0]) * 255);
        lut[at + 1] = Math.round(clampUnit(rgb[1]) * 255);
        lut[at + 2] = Math.round(clampUnit(rgb[2]) * 255);
        let alpha = 0;
        if (Number.isFinite(dataValue) && dataValue !== 0 && logAvailable && !(mapping.logScale && dataValue <= 0)) {
            alpha = sampleNormalizedOpacity(stops, displayIntensity(dataValue, mapping)) * globalAlpha;
        }
        lut[at + 3] = Math.round(clampUnit(alpha) * 255);
    }
    return lut;
}
