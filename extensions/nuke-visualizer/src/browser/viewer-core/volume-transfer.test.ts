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
import { getColormap } from './colormaps';
import { MAGNITUDE_COMPONENT, mapScalar, normalizeToRange, type ScalarMapping } from './scalar-mapping';
import {
    buildVolumeTransferLut,
    computeVolumeOpacityHistogram,
    DEFAULT_OPACITY_STOPS,
    DEFAULT_VOLUME_HISTOGRAM_BINS,
    DEFAULT_VOLUME_TRANSFER,
    intersectVolumeCropBox,
    MAX_OPACITY_STOPS,
    MAX_VOLUME_HISTOGRAM_BINS,
    MAX_VOLUME_HISTOGRAM_SAMPLES,
    applyVolumeTransferPatch,
    normalizeOpacityStops,
    normalizeVolumeBlendMode,
    normalizeVolumeCropBox,
    normalizeVolumeHistogramBins,
    sampleOpacity,
    VOLUME_BLEND_MODES,
    volumeCropIsFull,
    type OpacityStop,
    type VolumeBlendMode,
    type VolumeCropBox,
    type VolumeTransferOptions
} from './volume-transfer';

function testMapping(overrides: Partial<ScalarMapping> = {}): ScalarMapping {
    const definition = getColormap('Cool to Warm');
    if (!definition) {
        throw new Error('Cool to Warm colormap missing');
    }
    return { definition, range: [0, 10] as const, logScale: false, invert: false, component: MAGNITUDE_COMPONENT, ...overrides };
}

describe('normalizeOpacityStops', () => {
    it('sorts by t and clamps both coordinates into [0, 1]', () => {
        const stops = normalizeOpacityStops([
            { t: 0.8, alpha: 2 },
            { t: -3, alpha: -1 },
            { t: 0.4, alpha: 0.5 }
        ]);
        expect(stops).toEqual([
            { t: 0, alpha: 0 },
            { t: 0.4, alpha: 0.5 },
            { t: 0.8, alpha: 1 }
        ]);
    });

    it('collapses duplicate positions to the later input stop', () => {
        const stops = normalizeOpacityStops([
            { t: 0.75, alpha: 0.2 },
            { t: 0.25, alpha: 0.6 },
            { t: 0.25, alpha: 0.1 }
        ]);
        expect(stops).toEqual([
            { t: 0.25, alpha: 0.1 },
            { t: 0.75, alpha: 0.2 }
        ]);
    });

    it('drops non-finite positions and coerces non-finite alphas to zero', () => {
        expect(
            normalizeOpacityStops([
                { t: Number.NaN, alpha: 1 },
                { t: 0.4, alpha: Number.NaN }
            ])
        ).toEqual([{ t: 0.4, alpha: 0 }]);
    });

    it('falls back to the default ramp when nothing survives', () => {
        expect(normalizeOpacityStops([])).toEqual(DEFAULT_OPACITY_STOPS);
        expect(normalizeOpacityStops([{ t: Number.POSITIVE_INFINITY, alpha: 1 }])).toEqual(DEFAULT_OPACITY_STOPS);
    });

    it('returns a fresh array so callers can edit the fallback', () => {
        const stops = normalizeOpacityStops([]);
        stops[0] = { t: 0, alpha: 1 };
        expect(DEFAULT_OPACITY_STOPS[0]).toEqual({ t: 0, alpha: 0 });
    });

    it('caps long ramps without dropping the endpoints', () => {
        const many: OpacityStop[] = [];
        for (let i = 0; i < 40; i++) {
            many.push({ t: i / 39, alpha: i / 39 });
        }
        const stops = normalizeOpacityStops(many);
        expect(stops.length).toBe(MAX_OPACITY_STOPS);
        expect(stops[0].t).toBe(0);
        expect(stops[stops.length - 1].t).toBe(1);
        for (let i = 1; i < stops.length; i++) {
            expect(stops[i].t).toBeGreaterThan(stops[i - 1].t);
        }
    });
});

describe('sampleOpacity', () => {
    it('samples the default ramp endpoints and interior linearly', () => {
        expect(sampleOpacity(DEFAULT_OPACITY_STOPS, 0)).toBe(0);
        expect(sampleOpacity(DEFAULT_OPACITY_STOPS, 0.25)).toBe(0.25);
        expect(sampleOpacity(DEFAULT_OPACITY_STOPS, 0.5)).toBe(0.5);
        expect(sampleOpacity(DEFAULT_OPACITY_STOPS, 1)).toBe(1);
    });

    it('clamps outside the unit interval', () => {
        expect(sampleOpacity(DEFAULT_OPACITY_STOPS, -2)).toBe(0);
        expect(sampleOpacity(DEFAULT_OPACITY_STOPS, 9)).toBe(1);
    });

    it('interpolates a custom curve and normalizes unsorted input', () => {
        const stops: OpacityStop[] = [
            { t: 1, alpha: 0 },
            { t: 0, alpha: 0 },
            { t: 0.5, alpha: 1 }
        ];
        expect(sampleOpacity(stops, 0.25)).toBe(0.5);
        expect(sampleOpacity(stops, 0.5)).toBe(1);
        expect(sampleOpacity(stops, 0.75)).toBe(0.5);
    });

    it('holds the terminal stop outside a partial ramp', () => {
        const stops: OpacityStop[] = [
            { t: 0.25, alpha: 0.4 },
            { t: 0.75, alpha: 0.8 }
        ];
        expect(sampleOpacity(stops, 0)).toBe(0.4);
        expect(sampleOpacity(stops, 1)).toBe(0.8);
    });

    it('treats an empty list as the default ramp and non-finite t as invisible', () => {
        expect(sampleOpacity([], 0.5)).toBe(0.5);
        expect(sampleOpacity(DEFAULT_OPACITY_STOPS, Number.NaN)).toBe(0);
    });
});

describe('buildVolumeTransferLut', () => {
    it('builds the 256-entry texture with color parity and the identity alpha ramp', () => {
        const mapping = testMapping();
        const lut = buildVolumeTransferLut(mapping, [0, 10], DEFAULT_VOLUME_TRANSFER);
        expect(lut.length).toBe(256 * 4);
        expect(lut[0 * 4 + 3]).toBe(0);
        expect(lut[1 * 4 + 3]).toBe(1);
        expect(lut[2 * 4 + 3]).toBe(2);
        expect(lut[255 * 4 + 3]).toBe(255);
        const mid = 128 * 4;
        const midRgb = mapScalar(10 * (128 / 255), mapping)!;
        expect([lut[mid], lut[mid + 1], lut[mid + 2]]).toEqual([
            Math.round(midRgb[0] * 255),
            Math.round(midRgb[1] * 255),
            Math.round(midRgb[2] * 255)
        ]);
    });

    it('uses custom opacity stops for alpha while leaving RGB alone', () => {
        const mapping = testMapping();
        const options = {
            ...DEFAULT_VOLUME_TRANSFER,
            opacityStops: [
                { t: 0, alpha: 0 },
                { t: 0.5, alpha: 1 },
                { t: 1, alpha: 0.25 }
            ]
        };
        const lut = buildVolumeTransferLut(mapping, [0, 10], options, 3);
        expect(lut.length).toBe(3 * 4);
        expect(lut[0 * 4 + 3]).toBe(0);
        expect(lut[1 * 4 + 3]).toBe(255);
        expect(lut[2 * 4 + 3]).toBe(64);
        const topRgb = mapScalar(10, mapping)!;
        expect([lut[2 * 4], lut[2 * 4 + 1], lut[2 * 4 + 2]]).toEqual([
            Math.round(topRgb[0] * 255),
            Math.round(topRgb[1] * 255),
            Math.round(topRgb[2] * 255)
        ]);
    });

    it('applies a custom stop at t = 0 to non-zero cells', () => {
        const mapping = testMapping({ range: [1, 11] });
        const lut = buildVolumeTransferLut(
            mapping,
            [1, 11],
            {
                ...DEFAULT_VOLUME_TRANSFER,
                opacityStops: [
                    { t: 0, alpha: 0.5 },
                    { t: 1, alpha: 1 }
                ]
            },
            2
        );
        expect(lut[0 * 4 + 3]).toBe(128);
        expect(lut[1 * 4 + 3]).toBe(255);
    });

    it('keeps exact-zero cells transparent even when a custom ramp has a floor', () => {
        const lut = buildVolumeTransferLut(
            testMapping(),
            [0, 10],
            {
                ...DEFAULT_VOLUME_TRANSFER,
                opacityStops: [
                    { t: 0, alpha: 1 },
                    { t: 1, alpha: 1 }
                ]
            },
            2
        );
        expect(lut[0 * 4 + 3]).toBe(0);
        expect(lut[1 * 4 + 3]).toBe(255);
    });

    it('scales the whole ramp by the optional widget opacity', () => {
        const lut = buildVolumeTransferLut(testMapping(), [0, 10], DEFAULT_VOLUME_TRANSFER, 3, 0.5);
        expect([lut[0 * 4 + 3], lut[1 * 4 + 3], lut[2 * 4 + 3]]).toEqual([0, 64, 128]);
    });

    it('honors log scaling for alpha but not for the invert direction', () => {
        const mapping = testMapping({ range: [1, 100], logScale: true });
        const lut = buildVolumeTransferLut(mapping, [1, 100], DEFAULT_VOLUME_TRANSFER, 3);
        expect(lut[0 * 4 + 3]).toBe(0);
        const expectedMid = Math.round(normalizeToRange(Math.log(50.5), [Math.log(1), Math.log(100)]) * 255);
        expect(lut[1 * 4 + 3]).toBe(expectedMid);
        expect(lut[1 * 4 + 3]).toBeGreaterThan(128);
        expect(lut[2 * 4 + 3]).toBe(255);

        const inverted = buildVolumeTransferLut(
            testMapping({ range: [1, 100], logScale: true, invert: true }),
            [1, 100],
            DEFAULT_VOLUME_TRANSFER,
            3
        );
        // Alpha follows data magnitude; invert only flips the color ramp.
        expect(inverted[1 * 4 + 3]).toBe(expectedMid);
        expect([inverted[0 * 4], inverted[0 * 4 + 1], inverted[0 * 4 + 2]]).not.toEqual([lut[0 * 4], lut[0 * 4 + 1], lut[0 * 4 + 2]]);
    });

    it('keeps non-positive log values and non-finite ranges fully transparent', () => {
        const logMapping = testMapping({ range: [1, 100], logScale: true });
        const signed = buildVolumeTransferLut(logMapping, [-10, 10], DEFAULT_VOLUME_TRANSFER, 3);
        expect([signed[0 * 4 + 3], signed[1 * 4 + 3]]).toEqual([0, 0]);
        expect(signed[2 * 4 + 3]).toBe(128);

        const nanRange = buildVolumeTransferLut(testMapping(), [Number.NaN, Number.NaN], DEFAULT_VOLUME_TRANSFER, 3);
        expect([...nanRange.filter((_, index) => index % 4 === 3)]).toEqual([0, 0, 0]);

        const nanMappingRange = buildVolumeTransferLut(
            testMapping({ range: [Number.NaN, Number.NaN] }),
            [0, 10],
            DEFAULT_VOLUME_TRANSFER,
            3
        );
        expect([...nanMappingRange.filter((_, index) => index % 4 === 3)]).toEqual([0, 0, 0]);

        // A custom floor cannot revive values the log mapping cannot place.
        const floor = {
            ...DEFAULT_VOLUME_TRANSFER,
            opacityStops: [
                { t: 0, alpha: 1 },
                { t: 1, alpha: 1 }
            ]
        };
        const invalidLog = buildVolumeTransferLut(testMapping({ range: [0, 10], logScale: true }), [1, 10], floor, 2);
        expect([invalidLog[0 * 4 + 3], invalidLog[1 * 4 + 3]]).toEqual([0, 0]);
    });

    it('defaults to no crop (full extent) in the transfer options', () => {
        expect(DEFAULT_VOLUME_TRANSFER.crop).toBeUndefined();
    });

    it('defaults to MIP with shading off and the identity ramp', () => {
        expect(DEFAULT_VOLUME_TRANSFER.blendMode).toBe('mip');
        expect(DEFAULT_VOLUME_TRANSFER.shade).toBe(false);
        expect(DEFAULT_VOLUME_TRANSFER.opacityStops).toBe(DEFAULT_OPACITY_STOPS);
    });
});

describe('volume blend modes (MinIP)', () => {
    it('offers MIP, MinIP, and Composite in picker order', () => {
        const modes: readonly VolumeBlendMode[] = VOLUME_BLEND_MODES;
        expect(modes).toEqual(['mip', 'minip', 'composite']);
        // The default keeps the legacy look; MinIP is purely additive.
        expect(DEFAULT_VOLUME_TRANSFER.blendMode).toBe('mip');
    });

    it('normalizes known modes and falls back to MIP for garbage', () => {
        expect(normalizeVolumeBlendMode('mip')).toBe('mip');
        expect(normalizeVolumeBlendMode('minip')).toBe('minip');
        expect(normalizeVolumeBlendMode('composite')).toBe('composite');
        expect(normalizeVolumeBlendMode('average')).toBe('mip');
        expect(normalizeVolumeBlendMode(undefined)).toBe('mip');
        expect(normalizeVolumeBlendMode(null)).toBe('mip');
        expect(normalizeVolumeBlendMode(2)).toBe('mip');
        expect(normalizeVolumeBlendMode('bogus', 'composite')).toBe('composite');
    });

    it('leaves the LUT untouched by blend mode (the opacity curve applies at the sampled texel)', () => {
        // MinIP minimizes the packed sample in the shader, then reads the
        // same LUT MIP reads at its peak — so the transfer LUT itself must
        // be byte-identical across blend modes, custom stops included.
        const mapping = testMapping();
        const stops: OpacityStop[] = [
            { t: 0, alpha: 0 },
            { t: 0.5, alpha: 0.75 },
            { t: 1, alpha: 0.25 }
        ];
        const mip = buildVolumeTransferLut(mapping, [0, 10], { ...DEFAULT_VOLUME_TRANSFER, opacityStops: stops, blendMode: 'mip' });
        const minip = buildVolumeTransferLut(mapping, [0, 10], { ...DEFAULT_VOLUME_TRANSFER, opacityStops: stops, blendMode: 'minip' });
        const composite = buildVolumeTransferLut(mapping, [0, 10], {
            ...DEFAULT_VOLUME_TRANSFER,
            opacityStops: stops,
            blendMode: 'composite'
        });
        expect([...minip]).toEqual([...mip]);
        expect([...composite]).toEqual([...mip]);
    });
});

describe('computeVolumeOpacityHistogram', () => {
    it('matches the analytic uniform distribution over the mapping range', () => {
        // Values 0..99 over range [0, 100] with 10 bins: each decile holds
        // exactly 10 values (t = v/100 lands in bin v/10).
        const values = Array.from({ length: 100 }, (_unused, i) => i);
        const histogram = computeVolumeOpacityHistogram(values, testMapping({ range: [0, 100] }), { binCount: 10 });
        expect(histogram.bins).toEqual([10, 10, 10, 10, 10, 10, 10, 10, 10, 10]);
        expect(histogram.edges).toEqual([0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1]);
        expect(histogram.sampledCount).toBe(100);
        expect(histogram.totalCount).toBe(100);
        expect(histogram.finiteCount).toBe(100);
    });

    it('matches a hand-computed skewed distribution and clamps outside the range', () => {
        // Range [0, 10], 5 bins (width 2): [0,2): 0,1,1,0,-5(clamped 0) = 5 with
        // the below-range value; [2,4): 2,3 = 2; [4,6): 5 = 1; [6,8): 0;
        // [8,10]: 9,10,99(clamped 1) = 3.
        const histogram = computeVolumeOpacityHistogram([0, 1, 1, 0, -5, 2, 3, 5, 9, 10, 99], testMapping(), { binCount: 5 });
        expect(histogram.bins).toEqual([5, 2, 1, 0, 3]);
        expect(histogram.finiteCount).toBe(11);
    });

    it('skips non-finite values without binning them', () => {
        const histogram = computeVolumeOpacityHistogram([1, Number.NaN, 9, Number.POSITIVE_INFINITY], testMapping(), { binCount: 10 });
        expect(histogram.sampledCount).toBe(4);
        expect(histogram.finiteCount).toBe(2);
        expect(histogram.bins[1]).toBe(1);
        expect(histogram.bins[9]).toBe(1);
        expect(histogram.bins.reduce((sum, count) => sum + count, 0)).toBe(2);
    });

    it('bins by log display intensity and skips non-positive values under log', () => {
        const mapping = testMapping({ range: [1, 100], logScale: true });
        // t(1)=0, t(10)=0.5, t(100)=1; 0 and negatives are unplaceable.
        const histogram = computeVolumeOpacityHistogram([1, 10, 100, 0, -4], mapping, { binCount: 2 });
        expect(histogram.bins).toEqual([1, 2]);
        expect(histogram.sampledCount).toBe(5);
        expect(histogram.finiteCount).toBe(3);
    });

    it('caps the visit with a deterministic stride on large inputs', () => {
        const values = Array.from({ length: 1000 }, (_unused, i) => i % 10);
        const histogram = computeVolumeOpacityHistogram(values, testMapping(), { binCount: 10, maxSamples: 100 });
        // Stride 10 visits indices 0,10,20,... all value 0 -> bin 0 only.
        expect(histogram.totalCount).toBe(1000);
        expect(histogram.sampledCount).toBe(100);
        expect(histogram.bins[0]).toBe(100);
        expect(histogram.bins.reduce((sum, count) => sum + count, 0)).toBe(100);
        expect(MAX_VOLUME_HISTOGRAM_SAMPLES).toBeGreaterThan(0);
        expect(computeVolumeOpacityHistogram(values, testMapping(), { binCount: 10 }).sampledCount).toBeLessThanOrEqual(
            MAX_VOLUME_HISTOGRAM_SAMPLES
        );
    });

    it('normalizes bin counts and reports empty inputs', () => {
        expect(normalizeVolumeHistogramBins(undefined)).toBe(DEFAULT_VOLUME_HISTOGRAM_BINS);
        expect(normalizeVolumeHistogramBins(0)).toBe(DEFAULT_VOLUME_HISTOGRAM_BINS);
        expect(normalizeVolumeHistogramBins(9999)).toBe(MAX_VOLUME_HISTOGRAM_BINS);
        const empty = computeVolumeOpacityHistogram([], testMapping());
        expect(empty.bins).toEqual(new Array(DEFAULT_VOLUME_HISTOGRAM_BINS).fill(0));
        expect(empty.sampledCount).toBe(0);
        expect(empty.finiteCount).toBe(0);
    });
});

describe('volume crop box model', () => {
    const extentMin: [number, number, number] = [0, 0, 0];
    const extentMax: [number, number, number] = [10, 20, 30];

    it('defaults an absent crop to the full extent', () => {
        expect(normalizeVolumeCropBox(undefined, extentMin, extentMax)).toEqual({ min: [0, 0, 0], max: [10, 20, 30] });
        expect(normalizeVolumeCropBox(null, extentMin, extentMax)).toEqual({ min: [0, 0, 0], max: [10, 20, 30] });
        expect(volumeCropIsFull(normalizeVolumeCropBox(undefined, extentMin, extentMax), extentMin, extentMax)).toBe(true);
    });

    it('clamps each endpoint into its axis extent and orders swapped pairs', () => {
        const crop: VolumeCropBox = { min: [-5, 25, 100], max: [5, 15, -2] };
        expect(normalizeVolumeCropBox(crop, extentMin, extentMax)).toEqual({ min: [0, 15, 0], max: [5, 20, 30] });
        expect(volumeCropIsFull(normalizeVolumeCropBox(crop, extentMin, extentMax), extentMin, extentMax)).toBe(false);
    });

    it('falls back to the extent edge for non-finite coordinates', () => {
        const crop: VolumeCropBox = { min: [Number.NaN, 2, 3], max: [8, Number.POSITIVE_INFINITY, 4] };
        expect(normalizeVolumeCropBox(crop, extentMin, extentMax)).toEqual({ min: [0, 2, 3], max: [8, 20, 4] });
    });

    it('detects a full-extent crop and intersects overlapping windows', () => {
        expect(volumeCropIsFull({ min: [-9, -9, -9], max: [99, 99, 99] }, extentMin, extentMax)).toBe(true);
        expect(intersectVolumeCropBox({ min: [0, 0, 0], max: [10, 10, 10] }, { min: [5, -1, 2], max: [20, 4, 8] })).toEqual({
            min: [5, 0, 2],
            max: [10, 4, 8]
        });
        expect(intersectVolumeCropBox({ min: [0, 0, 0], max: [1, 1, 1] }, { min: [2, 0, 0], max: [3, 1, 1] })).toBeUndefined();
    });
});

describe('applyVolumeTransferPatch', () => {
    const extent: VolumeCropBox = { min: [0, 0, 0], max: [10, 20, 30] };
    const current: VolumeTransferOptions = {
        opacityStops: DEFAULT_OPACITY_STOPS,
        blendMode: 'mip',
        shade: false,
        crop: { min: [1, 1, 1], max: [9, 9, 9] }
    };

    it('returns the current options unchanged for an empty or absent patch', () => {
        expect(applyVolumeTransferPatch(current, {})).toBe(current);
        expect(applyVolumeTransferPatch(current, undefined)).toBe(current);
        expect(applyVolumeTransferPatch(current, null)).toBe(current);
    });

    it('normalizes opacity stops and keeps the untouched fields', () => {
        const next = applyVolumeTransferPatch(current, {
            opacityStops: [
                { t: 1.5, alpha: 2 },
                { t: -1, alpha: Number.NaN },
                { t: 0.5, alpha: 0.25 }
            ]
        });
        expect(next.opacityStops).toEqual([
            { t: 0, alpha: 0 },
            { t: 0.5, alpha: 0.25 },
            { t: 1, alpha: 1 }
        ]);
        expect(next.blendMode).toBe('mip');
        expect(next.shade).toBe(false);
        expect(next.crop).toEqual({ min: [1, 1, 1], max: [9, 9, 9] });
        expect(next).not.toBe(current);
    });

    it('keeps the current blend mode for unknown values and ignores non-boolean shade', () => {
        const next = applyVolumeTransferPatch(current, {
            blendMode: 'bogus' as VolumeBlendMode,
            shade: 'yes' as unknown as boolean
        });
        expect(next.blendMode).toBe('mip');
        expect(next.shade).toBe(false);
        expect(applyVolumeTransferPatch(current, { blendMode: 'minip', shade: true }).blendMode).toBe('minip');
        expect(applyVolumeTransferPatch(current, { blendMode: 'minip', shade: true }).shade).toBe(true);
    });

    it('clamps a crop patch into the extent and stores a full crop as undefined', () => {
        const clamped = applyVolumeTransferPatch(current, { crop: { min: [-5, 2, 3], max: [5, 99, 30] } }, extent);
        expect(clamped.crop).toEqual({ min: [0, 2, 3], max: [5, 20, 30] });
        const reset = applyVolumeTransferPatch(current, { crop: { min: extent.min, max: extent.max } }, extent);
        expect(reset.crop).toBeUndefined();
        const oversized = applyVolumeTransferPatch(current, { crop: { min: [-9, -9, -9], max: [99, 99, 99] } }, extent);
        expect(oversized.crop).toBeUndefined();
    });

    it('orders a crop patch against itself when no extent is given', () => {
        const next = applyVolumeTransferPatch(current, { crop: { min: [8, 5, 3], max: [2, 9, 3] } });
        expect(next.crop).toEqual({ min: [2, 5, 3], max: [8, 9, 3] });
    });
});
