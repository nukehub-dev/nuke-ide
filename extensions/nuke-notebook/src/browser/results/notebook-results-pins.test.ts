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
import {
    ResultPinInput,
    ResultPinStore,
    ResultSeries,
    checkSeriesCompatibility,
    computeRelativeDifference,
    computeSignedDifference
} from './notebook-results-pins';

function pin(pinId: string, overrides: Partial<ResultPinInput> = {}): ResultPinInput {
    return {
        pinId,
        label: 'Run 4',
        pinnedAt: 1_700_000_000_000,
        source: { documentKey: 'doc', cellHandle: 2, outputId: 'out-1' },
        targetDisplayName: 'Python · ide',
        outputId: 'out-1',
        mime: 'application/vnd.plotly.v1+json',
        data: { data: [{ x: [1, 2], y: [3, 4] }] },
        field: 'flux',
        units: 'n/cm2-s',
        quantity: 'scalar flux',
        ...overrides
    };
}

function series(overrides: Partial<ResultSeries> = {}): ResultSeries {
    return {
        label: 'Run 4',
        x: [1, 2, 3],
        y: [10, 20, 30],
        quantity: 'scalar flux',
        units: 'n/cm2-s',
        score: 'flux',
        normalization: 'per source particle',
        region: 'fuel',
        coordinateGrid: 'cartesian-3d',
        binEdges: [0, 1, 2],
        axes: { x: 'x [cm]', y: 'flux' },
        ...overrides
    };
}

describe('ResultPinStore', () => {
    it('freezes a snapshot and never mutates existing pins on later updates', () => {
        const store = new ResultPinStore();
        const input = pin('p1');
        const result = store.pin(input);
        expect(result.ok).toBe(true);
        (input.data as any).data[0].y[0] = 999;
        expect((store.get('p1')!.data as any).data[0].y[0]).toBe(3);
        expect(store.pin(pin('p1'))).toMatchObject({ ok: false, reason: 'duplicate' });
    });

    it('enforces count/byte capacity without silent eviction', () => {
        const store = new ResultPinStore({ maxPins: 1, maxBytes: 1000 });
        expect(store.pin(pin('p1', { bytes: 10 })).ok).toBe(true);
        const second = store.pin(pin('p2', { bytes: 10 }));
        expect(second).toMatchObject({ ok: false, reason: 'capacity' });
        expect(store.list().map((entry) => entry.pinId)).toEqual(['p1']);
        expect(store.unpin('p1')).toBe(true);
        expect(store.pin(pin('p2', { bytes: 10 })).ok).toBe(true);
        const huge = store.pin(pin('p3', { bytes: 1001 }));
        expect(huge).toMatchObject({ ok: false, reason: 'capacity' });
    });

    it('keeps the optional user-facing source cell label separate from the frozen source identity', () => {
        const store = new ResultPinStore();
        const result = store.pin(
            pin('p1', {
                sourceCellLabel: 'Cell 3 (exec-cell)',
                source: { documentKey: 'doc', cellHandle: 2, cellId: 'exec-cell', outputId: 'out-1' }
            })
        );
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        expect(result.pin.sourceCellLabel).toBe('Cell 3 (exec-cell)');
        expect(result.pin.source).toEqual({ documentKey: 'doc', cellHandle: 2, cellId: 'exec-cell', outputId: 'out-1' });
        expect(Object.isFrozen(result.pin)).toBe(true);

        expect(store.detachSource('doc')).toBe(1);
        expect(store.get('p1')?.detached).toBe(true);
        expect(store.get('p1')?.sourceCellLabel).toBe('Cell 3 (exec-cell)');
        expect(store.get('p1')?.source.cellHandle).toBe(2);
    });

    it('marks pins detached when their source cell or document is removed', () => {
        const store = new ResultPinStore();
        store.pin(pin('p1'));
        store.pin(pin('p2', { source: { documentKey: 'doc', cellHandle: 5, outputId: 'out-2' }, outputId: 'out-2' }));
        expect(store.detachSource('doc', 2)).toBe(1);
        expect(store.get('p1')?.detached).toBe(true);
        expect(store.get('p2')?.detached).toBe(false);
        expect(store.detachSource('doc')).toBe(1);
        expect(store.get('p2')?.detached).toBe(true);
    });
});

describe('explicit scientific comparison', () => {
    it('requires exact matching quantity, units, grid, sampling and normalization', () => {
        expect(checkSeriesCompatibility(series(), series()).compatible).toBe(true);
        expect(checkSeriesCompatibility(series(), series({ units: 'n/m2-s' })).reasons).toContain('units differs (n/cm2-s vs n/m2-s)');
        expect(checkSeriesCompatibility(series(), series({ x: [1, 2, 4] })).reasons).toContain('sample x coordinates differ');
        expect(checkSeriesCompatibility(series(), series({ binEdges: [0, 2, 2] })).reasons).toContain('bin edges differ');
        const missing = checkSeriesCompatibility(series({ units: undefined }), series({ units: undefined }));
        expect(missing.compatible).toBe(false);
        expect(missing.reasons.join(' ')).toContain('quantity or units are unset');
    });

    it('computes signed and relative differences with documented masks', () => {
        const signed = computeSignedDifference([1, 2, 0, Number.NaN], [2, 4, 1, 5]);
        expect(signed.difference).toEqual([1, 2, 1, null]);
        expect(signed.masked).toEqual([{ index: 3, reason: 'non-finite input' }]);
        const relative = computeRelativeDifference([1, 0, 2, Number.NaN], [3, 1, 1, 4]);
        expect(relative.relative).toEqual([2, null, -0.5, null]);
        expect(relative.denominatorRule).toBe('absolute-baseline');
        expect(relative.masked.map((entry) => entry.reason)).toEqual(['zero baseline denominator', 'non-finite input']);
        expect(computeSignedDifference([1], [2, 3]).masked).toEqual([{ index: 1, reason: 'sample count differs' }]);
    });
});
