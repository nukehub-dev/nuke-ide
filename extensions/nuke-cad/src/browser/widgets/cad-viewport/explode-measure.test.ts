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

import { describe, expect, it } from 'vitest';
import {
    canPinMeasurement,
    classifyMeasurementExplode,
    EXPLODE_MEASURE_ASSEMBLED_LABEL,
    EXPLODE_MEASURE_EXPLODED_LABEL,
    EXPLODE_MEASURE_PIN_DISABLED_REASON,
    EXPLODE_MEASURE_VIEW_CHANGED_TEXT,
    EXPLODE_MEASURE_WARNING,
    explodeFactorsEqual,
    explodeMeasureTransition,
    explodeMeasureWarningVisible,
    explodePinDisabledReason,
    formatExplodePercent,
    isExplodedFactor,
    isMeasurementAnnotationVisible,
    normalizeExplodeFactor,
    pruneExplodeCaptures,
    withAssembledCaptures,
    withExplodeCapture,
    withoutExplodeCapture
} from './explode-measure';

describe('explode factor normalization', () => {
    it('clamps like the renderer (non-finite reads assembled)', () => {
        expect(normalizeExplodeFactor(0.5)).toBe(0.5);
        expect(normalizeExplodeFactor(-1)).toBe(0);
        expect(normalizeExplodeFactor(2)).toBe(1);
        expect(normalizeExplodeFactor(Number.NaN)).toBe(0);
        expect(normalizeExplodeFactor(Number.POSITIVE_INFINITY)).toBe(0);
    });
    it('compares factors with the renderer epsilon', () => {
        expect(explodeFactorsEqual(0.5, 0.5)).toBe(true);
        expect(explodeFactorsEqual(0.5, 0.5 + 1e-10)).toBe(true);
        expect(explodeFactorsEqual(0.5, 0.51)).toBe(false);
        expect(explodeFactorsEqual(0, Number.NaN)).toBe(true);
        expect(isExplodedFactor(0)).toBe(false);
        expect(isExplodedFactor(0.01)).toBe(true);
        expect(formatExplodePercent(0.5)).toBe('50%');
        expect(formatExplodePercent(1.4)).toBe('100%');
    });
});

describe('capture map helpers', () => {
    it('records captures immutably and clamps the factor', () => {
        const empty = new Map();
        const next = withExplodeCapture(empty, 'm1', 0.5);
        expect(empty.has('m1')).toBe(false);
        expect(next.get('m1')?.factor).toBe(0.5);
        expect(withExplodeCapture(empty, 'm2', 7).get('m2')?.factor).toBe(1);
    });
    it('seeds assembled captures without overwriting live ones', () => {
        const captures = withExplodeCapture(new Map(), 'live', 0.8);
        const seeded = withAssembledCaptures(captures, ['live', 'saved']);
        expect(seeded.get('live')?.factor).toBe(0.8);
        expect(seeded.get('saved')?.factor).toBe(0);
        expect(captures.has('saved')).toBe(false);
    });
    it('removes and prunes captures for deleted readings', () => {
        const captures = new Map([
            ['a', { factor: 0 }],
            ['b', { factor: 0.5 }],
            ['c', { factor: 1 }]
        ]);
        expect(withoutExplodeCapture(captures, 'b').has('b')).toBe(false);
        expect(pruneExplodeCaptures(captures, ['a', 'c'])).toEqual(
            new Map([
                ['a', { factor: 0 }],
                ['c', { factor: 1 }]
            ])
        );
    });
});

describe('classification and pinning', () => {
    const captures = withAssembledCaptures(withExplodeCapture(new Map(), 'exploded', 0.5), ['saved']);
    it('classifies assembled, saved, and exploded readings', () => {
        expect(classifyMeasurementExplode(captures, 'saved', 0.8)).toMatchObject({
            state: 'assembled',
            captureFactor: 0,
            canPin: true,
            displayText: EXPLODE_MEASURE_ASSEMBLED_LABEL,
            matchesCurrentFactor: false
        });
        expect(classifyMeasurementExplode(captures, 'exploded', 0.5)).toMatchObject({
            state: 'exploded',
            captureFactor: 0.5,
            canPin: false,
            displayText: EXPLODE_MEASURE_EXPLODED_LABEL,
            detailText: 'Measured in exploded view (50%)',
            matchesCurrentFactor: true
        });
        expect(classifyMeasurementExplode(captures, 'exploded', 0)).toMatchObject({ state: 'exploded', matchesCurrentFactor: false });
        // Unrecorded ids fall back to assembled (pre-map legacy rows).
        expect(classifyMeasurementExplode(captures, 'unknown', 0.5).state).toBe('assembled');
    });
    it('allows pinning only assembled readings and explains the refusal', () => {
        expect(canPinMeasurement(captures, 'saved')).toBe(true);
        expect(canPinMeasurement(captures, 'exploded')).toBe(false);
        expect(canPinMeasurement(captures, 'unknown')).toBe(true);
        expect(explodePinDisabledReason(captures, 'saved')).toBeUndefined();
        expect(explodePinDisabledReason(captures, 'exploded')).toBe(EXPLODE_MEASURE_PIN_DISABLED_REASON);
        // An exploded reading never becomes pinnable just by returning to 0%.
        expect(canPinMeasurement(withExplodeCapture(captures, 'at-zero-now', 0), 'at-zero-now')).toBe(true);
        expect(canPinMeasurement(captures, 'exploded')).toBe(false);
    });
    it('restores an annotation only on the captured axis, except at zero', () => {
        const x = withExplodeCapture(captures, 'm', 1, [1, 0, 0]);
        expect(isMeasurementAnnotationVisible(x, 'm', 1, [1, 0, 0])).toBe(true);
        expect(isMeasurementAnnotationVisible(x, 'm', 1, [0, 1, 0])).toBe(false);
        expect(isMeasurementAnnotationVisible(x, 'm', 1)).toBe(false);
        expect(isMeasurementAnnotationVisible(x, 'saved', 0, [0, 1, 0])).toBe(true);
        expect(classifyMeasurementExplode(x, 'm', 1).canPin).toBe(false);
    });
    it('shows canvas annotations only at the capture factor', () => {
        expect(isMeasurementAnnotationVisible(captures, 'saved', 0)).toBe(true);
        expect(isMeasurementAnnotationVisible(captures, 'saved', 0.5)).toBe(false);
        expect(isMeasurementAnnotationVisible(captures, 'exploded', 0.5)).toBe(true);
        expect(isMeasurementAnnotationVisible(captures, 'exploded', 0)).toBe(false);
        expect(isMeasurementAnnotationVisible(captures, 'exploded', 1)).toBe(false);
    });
});

describe('warning and transitions', () => {
    it('shows the warning only above zero with readings visible or the tool open', () => {
        expect(EXPLODE_MEASURE_WARNING).toBe('Parts are spread apart. Existing measurements use their original positions.');
        expect(explodeMeasureWarningVisible(0.5, { measurementCount: 1, measureActive: false })).toBe(true);
        expect(explodeMeasureWarningVisible(0.5, { measurementCount: 0, measureActive: true })).toBe(true);
        expect(explodeMeasureWarningVisible(0.5, { measurementCount: 0, measureActive: false })).toBe(false);
        expect(explodeMeasureWarningVisible(0, { measurementCount: 3, measureActive: true })).toBe(false);
    });
    it('clears pending picks on an actual factor change only', () => {
        expect(explodeMeasureTransition(0, 0.5, true)).toEqual({
            factorChanged: true,
            clearPendingPoints: true,
            announcement: EXPLODE_MEASURE_VIEW_CHANGED_TEXT
        });
        expect(explodeMeasureTransition(0.5, 1, true).clearPendingPoints).toBe(true);
        // Slider noise within the epsilon is not a change.
        expect(explodeMeasureTransition(0.5, 0.5 + 1e-10, true)).toEqual({
            factorChanged: false,
            clearPendingPoints: false,
            announcement: undefined
        });
        // No pending points: nothing to clear, nothing to announce.
        expect(explodeMeasureTransition(0, 0.5, false)).toEqual({
            factorChanged: true,
            clearPendingPoints: false,
            announcement: undefined
        });
        expect(EXPLODE_MEASURE_VIEW_CHANGED_TEXT).toBe('View changed. Pick the first point again.');
    });
    it('covers the 0 -> 50 -> 100 -> 0 slider journey', () => {
        let captures = withExplodeCapture(new Map(), 'pinned', 0);
        expect(isMeasurementAnnotationVisible(captures, 'pinned', 0.5)).toBe(false);
        captures = withExplodeCapture(captures, 'temporary', 0.5);
        // Mid-angle slider move at 100% clears pending and hides the 50% annotation.
        expect(explodeMeasureTransition(0.5, 1, true).clearPendingPoints).toBe(true);
        expect(isMeasurementAnnotationVisible(captures, 'temporary', 1)).toBe(false);
        // Back at 0% the assembled annotation returns; the exploded one stays list-only.
        expect(isMeasurementAnnotationVisible(captures, 'pinned', 0)).toBe(true);
        expect(isMeasurementAnnotationVisible(captures, 'temporary', 0)).toBe(false);
        expect(canPinMeasurement(captures, 'temporary')).toBe(false);
    });
});
