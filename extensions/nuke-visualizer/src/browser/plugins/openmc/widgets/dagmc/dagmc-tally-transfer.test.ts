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
// SUBSTITUTE GOODS; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
// INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
// CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
// ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
// POSSIBILITY OF SUCH DAMAGE.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { describe, expect, it } from 'vitest';
import { DEFAULT_VOLUME_TRANSFER, type VolumeOpacityHistogram } from '../../../../viewer-core/volume-transfer';
import {
    buildTallyVolumeSettings,
    resolveTallyVolumeCellArray,
    tallyVolumeHistogramKey,
    type TallyVolumeArrayLike
} from './dagmc-tally-transfer';

const dims: [number, number, number] = [2, 2, 2];

function tallyArray(overrides: Partial<TallyVolumeArrayLike> = {}): TallyVolumeArrayLike {
    return {
        name: 'flux-mean',
        association: 'cell',
        components: 1,
        values: new Float64Array([0, 1, 2, 3, 4, 5, 6, 7]),
        ...overrides
    };
}

describe('resolveTallyVolumeCellArray', () => {
    it('resolves the mapped cell array matching the grid', () => {
        const array = tallyArray();
        expect(resolveTallyVolumeCellArray([array], 'Cell: flux-mean', dims)).toEqual({ array, tupleCount: 8 });
    });

    it('counts tuples for multi-component arrays', () => {
        const array = tallyArray({ components: 3, values: new Float64Array(24) });
        expect(resolveTallyVolumeCellArray([array], 'Cell: flux-mean', dims)?.tupleCount).toBe(8);
    });

    it('declines Solid Color, categorical, point, missing, and mismatched arrays', () => {
        expect(resolveTallyVolumeCellArray([tallyArray()], 'Solid Color', dims)).toBeUndefined();
        expect(resolveTallyVolumeCellArray([tallyArray()], 'Material', dims)).toBeUndefined();
        expect(resolveTallyVolumeCellArray([tallyArray({ association: 'point' })], 'Cell: flux-mean', dims)).toBeUndefined();
        expect(resolveTallyVolumeCellArray([tallyArray()], 'Cell: other', dims)).toBeUndefined();
        expect(resolveTallyVolumeCellArray([tallyArray({ values: new Float64Array(7) })], 'Cell: flux-mean', dims)).toBeUndefined();
        expect(resolveTallyVolumeCellArray([], 'Cell: flux-mean', dims)).toBeUndefined();
    });
});

describe('tallyVolumeHistogramKey', () => {
    const mapping = { range: [0, 10] as readonly [number, number], logScale: false };

    it('is stable for identical inputs and changes with array, component, or mapping', () => {
        const key = tallyVolumeHistogramKey(tallyArray(), -1, mapping);
        expect(tallyVolumeHistogramKey(tallyArray(), -1, mapping)).toBe(key);
        expect(tallyVolumeHistogramKey(tallyArray(), 0, mapping)).not.toBe(key);
        expect(tallyVolumeHistogramKey(tallyArray({ name: 'energy' }), -1, mapping)).not.toBe(key);
        expect(tallyVolumeHistogramKey(tallyArray(), -1, { range: [0, 5], logScale: false })).not.toBe(key);
        expect(tallyVolumeHistogramKey(tallyArray(), -1, { range: mapping.range, logScale: true })).not.toBe(key);
    });
});

describe('buildTallyVolumeSettings', () => {
    const histogram: VolumeOpacityHistogram = {
        binCount: 2,
        bins: [3, 1],
        edges: [0, 0.5, 1],
        sampledCount: 4,
        totalCount: 8,
        finiteCount: 4
    };

    it('carries the legacy pair plus transfer, effective crop, extent, and histogram', () => {
        const settings = buildTallyVolumeSettings({
            visible: true,
            smooth: true,
            smoothAvailable: true,
            transfer: {
                opacityStops: [{ t: 0.5, alpha: 0.75 }],
                blendMode: 'composite',
                shade: true,
                crop: { min: [1, 0, 2], max: [3, 4, 5] }
            },
            grid: { min: [-1, 0, 0], max: [4, 4, 6] },
            histogram
        });
        expect(settings.visible).toBe(true);
        expect(settings.smooth).toBe(true);
        expect(settings.smoothAvailable).toBe(true);
        expect(settings.opacityStops).toEqual([{ t: 0.5, alpha: 0.75 }]);
        expect(settings.blendMode).toBe('composite');
        expect(settings.shade).toBe(true);
        expect(settings.crop).toEqual({ min: [1, 0, 2], max: [3, 4, 5] });
        expect(settings.cropExtent).toEqual({ min: [-1, 0, 0], max: [4, 4, 6] });
        expect(settings.histogram).toBe(histogram);
    });

    it('reports the full extent as the effective crop when no crop is stored', () => {
        const settings = buildTallyVolumeSettings({
            visible: false,
            smooth: false,
            smoothAvailable: false,
            transfer: DEFAULT_VOLUME_TRANSFER,
            grid: { min: [0, 0, 0], max: [4, 4, 6] }
        });
        expect(settings.crop).toEqual({ min: [0, 0, 0], max: [4, 4, 6] });
        expect(settings.cropExtent).toEqual({ min: [0, 0, 0], max: [4, 4, 6] });
        expect(settings.histogram).toBeUndefined();
        expect(settings.blendMode).toBe('mip');
    });

    it('clamps a stored crop past the grid into the reported effective crop', () => {
        const settings = buildTallyVolumeSettings({
            visible: true,
            smooth: true,
            smoothAvailable: true,
            transfer: { ...DEFAULT_VOLUME_TRANSFER, crop: { min: [-5, 0, 0], max: [99, 4, 6] } },
            grid: { min: [0, 0, 0], max: [4, 4, 6] }
        });
        expect(settings.crop).toEqual({ min: [0, 0, 0], max: [4, 4, 6] });
    });

    it('omits crop and histogram without a grid', () => {
        const settings = buildTallyVolumeSettings({
            visible: true,
            smooth: false,
            smoothAvailable: false,
            transfer: DEFAULT_VOLUME_TRANSFER
        });
        expect(settings.crop).toBeUndefined();
        expect(settings.cropExtent).toBeUndefined();
        expect(settings.histogram).toBeUndefined();
        expect(settings.smoothAvailable).toBe(false);
    });
});
