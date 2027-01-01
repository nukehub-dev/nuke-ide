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
// 3. Neither the name of the copyright holder nor the names of its contributors
//    may be used to endorse or promote products derived from this software
//    without specific prior written permission.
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
import { buildSyntheticPointApplied, syntheticPointSeries } from './reference-fixtures.test-support';
import type { Applied, PlotView, Row, Scale } from './reference-types';
import {
    applyPlotViewScaleChange,
    collectPlotViewSamples,
    defaultPlotView,
    formatNonlinearTickLabels,
    hasSuppliedUncertainty,
    inverseTransformScaleValue,
    isolateUncertaintySelection,
    planAxis,
    resetInvalidPlotViewScales,
    summarizeUncertaintyOverlap,
    symlogInverse,
    symlogTransform,
    toggleUncertaintySelection,
    transformScaleValue,
    updateSymlogConstant,
    validatePlotViewScales
} from './reference-scale';

function positiveApplied(options: { readonly withReferenceU?: boolean } = {}): Applied {
    const base = buildSyntheticPointApplied();
    const reference = syntheticPointSeries('reference', {
        grid: { kind: 'points', x: [1, 2, 4, 8] },
        values: [2, 4, 6, 8],
        ...(options.withReferenceU === false
            ? { absoluteStandardUncertainty: undefined }
            : { absoluteStandardUncertainty: [0.1, 0.2, 0.3, 0.4] })
    });
    const calculation = syntheticPointSeries('calculation', {
        grid: { kind: 'points', x: [1, 2, 4, 8] },
        values: [2.1, 4.1, 6.1, 8.1]
    });
    const rows: Row[] = [0, 1, 2, 3].map((index) => ({
        index,
        delta: { value: calculation.values[index] - reference.values[index] },
        relative: { value: (calculation.values[index] - reference.values[index]) / reference.values[index] },
        ratio: { value: calculation.values[index] / reference.values[index] }
    }));
    return { ...base, reference, calculation, rows };
}

describe('reference scale planner', () => {
    it('maps 1, 2, 4, 8 to equal log10 intervals with inverse mapping and positive ticks', () => {
        const plan = planAxis([1, 2, 4, 8], { kind: 'log10' }, 300);
        expect(plan.ok).toBe(true);
        if (!plan.ok) {
            return;
        }
        const positions = [1, 2, 4, 8].map((value) => plan.project(value) as number);
        expect(positions.every((position) => Number.isFinite(position))).toBe(true);
        expect(positions[1] - positions[0]).toBeCloseTo(positions[2] - positions[1], 6);
        expect(positions[2] - positions[1]).toBeCloseTo(positions[3] - positions[2], 6);
        expect(plan.ticks.length).toBeGreaterThanOrEqual(2);
        expect(plan.ticks.every((tick) => tick.value > 0 && Number.isFinite(tick.position))).toBe(true);
        expect(plan.scaleKind).toBe('log10');
        expect(plan.scaleSuffix).toContain('[log10');
        expect(plan.unproject(positions[1])).toBeCloseTo(2, 10);
        const transformed = plan.transform(8) as number;
        expect(plan.inverseTransform(transformed)).toBeCloseTo(8, 10);
    });

    it('refuses zero on log10 with the axis, first incompatible series and row, and guidance', () => {
        const plan = planAxis(
            [
                { value: 1, series: 'reference', row: 1, role: 'value' },
                { value: 0, series: 'reference', row: 2, role: 'value' }
            ],
            { kind: 'log10' },
            300,
            undefined,
            { axisId: 'overlay' }
        );
        expect(plan.ok).toBe(false);
        if (plan.ok) {
            return;
        }
        expect(plan.axis).toBe('overlay');
        expect(plan.code).toBe('nonpositive-log-sample');
        expect(plan.firstIncompatible).toMatchObject({ axis: 'overlay', series: 'reference', row: 2, value: 0 });
        expect(plan.message).toContain('Overlay y-axis');
        expect(plan.message).toContain('reference');
        expect(plan.message).toContain('row 2');
        expect(plan.message).toMatch(/linear or symlog/i);
    });

    it('refuses a visible zero y-u endpoint, while hidden bars do not disqualify positive data', () => {
        const applied = positiveApplied();
        const withZeroLower = {
            ...applied,
            reference: { ...applied.reference, absoluteStandardUncertainty: [2, 0.2, 0.3, 0.4] }
        };
        const baseView = defaultPlotView(withZeroLower, 'delta');
        const visibleBarsView: PlotView = { ...baseView, overlay: { kind: 'log10' }, uncertaintyIds: ['reference'] };
        const visibleSamples = collectPlotViewSamples(withZeroLower, 'delta', visibleBarsView);
        const visibleValidation = validatePlotViewScales(visibleBarsView, visibleSamples);
        expect(visibleValidation.ok).toBe(false);
        expect(visibleValidation.first?.axis).toBe('overlay');
        expect(visibleValidation.first?.firstIncompatible).toMatchObject({
            axis: 'overlay',
            series: 'reference',
            row: 1,
            role: 'lower-endpoint'
        });
        expect(visibleValidation.first?.message).toMatch(/linear or symlog/i);

        const hiddenBarsView: PlotView = { ...baseView, overlay: { kind: 'log10' }, uncertaintyIds: [] };
        const hiddenSamples = collectPlotViewSamples(withZeroLower, 'delta', hiddenBarsView);
        expect(validatePlotViewScales(hiddenBarsView, hiddenSamples).ok).toBe(true);
        expect(hiddenSamples.overlay.some((sample) => sample.role === 'lower-endpoint')).toBe(false);
    });

    it('treats a positive log overlay with a synthetic zero baseline as valid', () => {
        const applied = positiveApplied();
        const view: PlotView = { ...defaultPlotView(applied, 'delta'), overlay: { kind: 'log10' } };
        const samples = collectPlotViewSamples(applied, 'delta', view);
        expect(samples.overlay.every((sample) => sample.value > 0)).toBe(true);
        expect(validatePlotViewScales(view, samples).ok).toBe(true);
    });

    it('maps symlog through zero with stable transforms and preserves a zero tick', () => {
        const values = [-99, -9, 0, 9, 99];
        const transformed = values.map((value) => symlogTransform(value, 1) as number);
        expect(transformed[0]).toBeCloseTo(-2, 12);
        expect(transformed[1]).toBeCloseTo(-1, 12);
        expect(transformed[2]).toBe(0);
        expect(transformed[3]).toBeCloseTo(1, 12);
        expect(transformed[4]).toBeCloseTo(2, 12);
        for (let index = 0; index < values.length; index += 1) {
            expect(symlogInverse(transformed[index], 1)).toBeCloseTo(values[index], 8);
        }
        const plan = planAxis(values, { kind: 'symlog', constant: 1 }, 300);
        expect(plan.ok).toBe(true);
        if (!plan.ok) {
            return;
        }
        expect(plan.scaleSuffix).toContain('symlog c=1');
        expect(plan.domainMin).toBeLessThanOrEqual(0);
        expect(plan.domainMax).toBeGreaterThanOrEqual(0);
        expect(plan.ticks.some((tick) => tick.value === 0 && tick.label === '0')).toBe(true);
        expect(plan.project(0)).toBeDefined();
        expect(plan.unproject(plan.project(-9) as number)).toBeCloseTo(-9, 6);
        expect(plan.scaleDescriptor).toBe('symlog (c=1)');
    });

    it('rejects non-positive, NaN and infinite symlog constants', () => {
        for (const constant of [0, -1, -0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
            const plan = planAxis([-1, 1], { kind: 'symlog', constant }, 200);
            expect(plan.ok).toBe(false);
            if (!plan.ok) {
                expect(plan.code).toBe('invalid-scale');
                expect(plan.message).toContain('positive finite');
            }
        }
        expect(symlogTransform(1, 0)).toBeUndefined();
        expect(symlogInverse(1, Number.NaN)).toBeUndefined();
    });

    it('skips masked ratio rows and keeps all-masked derived samples empty', () => {
        const applied = buildSyntheticPointApplied();
        const view: PlotView = { ...defaultPlotView(applied, 'ratio'), derived: { kind: 'log10' } };
        const samples = collectPlotViewSamples(applied, 'ratio', view);
        expect(samples.derived).toHaveLength(3);
        expect(samples.derived.every((sample) => sample.value > 0)).toBe(true);
        expect(validatePlotViewScales(view, samples).ok).toBe(true);
        const allMasked: Applied = {
            ...applied,
            rows: applied.rows.map((row) => ({ ...row, ratio: { value: null, reason: 'zero-reference' } }))
        };
        const maskedView: PlotView = { ...defaultPlotView(allMasked, 'ratio'), derived: { kind: 'log10' } };
        const maskedSamples = collectPlotViewSamples(allMasked, 'ratio', maskedView);
        expect(maskedSamples.derived).toHaveLength(0);
        expect(validatePlotViewScales(maskedView, maskedSamples).ok).toBe(true);
    });

    it('keeps linear offset notation and distinct adaptive ticks for coordinates 10000-10002', () => {
        const plan = planAxis([10000, 10001, 10002], { kind: 'linear' }, 300);
        expect(plan.ok).toBe(true);
        if (!plan.ok) {
            return;
        }
        expect(plan.offset).toBe(10000);
        expect(plan.offsetLabel).toBe('+1e4');
        expect(plan.scaleSuffix).toBe(' [offset +1e4]');
        expect(plan.ticks.length).toBeGreaterThanOrEqual(2);
        expect(new Set(plan.ticks.map((tick) => tick.label)).size).toBe(plan.ticks.length);

        const tiny = planAxis([10000, 10000 + 1e-10, 10000 + 2e-10], { kind: 'linear' }, 300);
        expect(tiny.ok).toBe(true);
        if (!tiny.ok) {
            return;
        }
        expect(tiny.offsetLabel).toBe('+1e4');
        expect(tiny.ticks.length).toBeGreaterThanOrEqual(2);
        expect(new Set(tiny.ticks.map((tick) => tick.label)).size).toBe(tiny.ticks.length);
    });

    it('pads single-point and constant domains with a positive finite span', () => {
        const scales: readonly Scale[] = [{ kind: 'linear' }, { kind: 'log10' }, { kind: 'symlog', constant: 1 }];
        for (const scale of scales) {
            const plan = planAxis([4], scale, 200);
            expect(plan.ok).toBe(true);
            if (!plan.ok) {
                continue;
            }
            expect(plan.domainMax).toBeGreaterThan(plan.domainMin);
            expect(Number.isFinite(plan.domainMin)).toBe(true);
            expect(Number.isFinite(plan.domainMax)).toBe(true);
            if (scale.kind === 'log10') {
                expect(plan.domainMin).toBeGreaterThan(0);
            }
            const projected = plan.project(4);
            expect(projected).toBeDefined();
            expect(plan.unproject(projected as number)).toBeCloseTo(4, 6);
        }
    });

    it('guards extreme finite values without producing NaN or Infinity', () => {
        expect(inverseTransformScaleValue(10000, { kind: 'log10' })).toBeUndefined();
        expect(symlogInverse(10000, 1)).toBeUndefined();
        const symlogExtreme = planAxis([-Number.MAX_VALUE, 0, Number.MAX_VALUE], { kind: 'symlog', constant: 1 }, 300);
        expect(symlogExtreme.ok).toBe(true);
        if (symlogExtreme.ok) {
            expect(Number.isFinite(symlogExtreme.domainMin)).toBe(true);
            expect(Number.isFinite(symlogExtreme.domainMax)).toBe(true);
            expect(symlogExtreme.ticks.every((tick) => Number.isFinite(tick.value) && Number.isFinite(tick.position))).toBe(true);
            expect(Number.isFinite(symlogExtreme.project(Number.MAX_VALUE) as number)).toBe(true);
        }
        const logExtreme = planAxis([Number.MIN_VALUE, 1, Number.MAX_VALUE], { kind: 'log10' }, 300);
        expect(logExtreme.ok).toBe(true);
        if (logExtreme.ok) {
            expect(logExtreme.domainMin).toBeGreaterThan(0);
            expect(Number.isFinite(logExtreme.domainMin)).toBe(true);
            expect(Number.isFinite(logExtreme.domainMax)).toBe(true);
            expect(logExtreme.ticks.every((tick) => Number.isFinite(tick.value) && Number.isFinite(tick.position))).toBe(true);
        }
        expect(transformScaleValue(Number.MAX_VALUE, { kind: 'log10' })).toBeCloseTo(Math.log10(Number.MAX_VALUE), 10);
    });

    it('validates and resets only invalid axes, preserving previous view on refused changes', () => {
        const applied = positiveApplied();
        const base = defaultPlotView(applied, 'delta');
        const validView: PlotView = { ...base, overlay: { kind: 'log10' }, derived: { kind: 'symlog', constant: 1 } };
        const samples = collectPlotViewSamples(applied, 'delta', validView);
        expect(validatePlotViewScales(validView, samples).ok).toBe(true);

        const appliedWithZeroDelta: Applied = {
            ...applied,
            rows: applied.rows.map((row, index) => (index === 0 ? { ...row, delta: { value: 0 } } : row))
        };
        const invalidView: PlotView = { ...validView, derived: { kind: 'log10' } };
        const invalidSamples = collectPlotViewSamples(appliedWithZeroDelta, 'delta', invalidView);
        const reset = resetInvalidPlotViewScales(invalidView, invalidSamples);
        expect(reset.refusals).toHaveLength(1);
        expect(reset.refusals[0].axis).toBe('derived');
        expect(reset.view.derived).toEqual({ kind: 'linear' });
        expect(reset.view.overlay).toEqual({ kind: 'log10' });
        expect(reset.notes.join(' ')).toContain('Metric y-axis');
        expect(reset.notes.join(' ')).toContain('Reset metric Y axis to linear');

        const current: PlotView = { ...base, derived: { kind: 'linear' } };
        const currentSamples = collectPlotViewSamples(appliedWithZeroDelta, 'delta', current);
        const proposed = applyPlotViewScaleChange(current, 'derived', { kind: 'log10' }, currentSamples);
        expect(proposed.ok).toBe(false);
        expect(proposed.view).toBe(current);
        expect(proposed.refusal?.firstIncompatible).toMatchObject({ axis: 'derived', series: 'metric', row: 1, value: 0 });
        expect(proposed.refusal?.message).toMatch(/linear or symlog/i);
    });

    it('updates symlog constants only with valid positive finite values', () => {
        const applied = positiveApplied();
        const base = defaultPlotView(applied, 'delta');
        const view: PlotView = { ...base, overlay: { kind: 'symlog', constant: 1 } };
        const samples = collectPlotViewSamples(applied, 'delta', view);
        const updated = updateSymlogConstant(view, 2.5, samples);
        expect(updated.ok).toBe(true);
        expect(updated.view.overlay).toEqual({ kind: 'symlog', constant: 2.5 });
        for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
            const refused = updateSymlogConstant(view, bad, samples);
            expect(refused.ok).toBe(false);
            expect(refused.view).toBe(view);
            expect(refused.refusal?.code).toBe('invalid-constant');
        }
    });

    it('tracks supplied uncertainty (including zero), toggles, isolates and overlap', () => {
        const applied = positiveApplied();
        const zeroU = {
            ...applied.reference,
            absoluteStandardUncertainty: [0, 0, 0, 0]
        };
        expect(hasSuppliedUncertainty(zeroU)).toBe(true);
        expect(hasSuppliedUncertainty({ ...applied.reference, absoluteStandardUncertainty: undefined })).toBe(false);
        const baseView = defaultPlotView(applied, 'delta');
        expect(baseView.uncertaintyIds).toEqual(['reference']);
        const unavailable = toggleUncertaintySelection(baseView, 'calculation', ['reference']);
        expect(unavailable).toBe(baseView);
        const withCalc: Applied = {
            ...applied,
            calculation: { ...applied.calculation, absoluteStandardUncertainty: [0.05, 0.1, 0.15, 0.2] }
        };
        const toggled = toggleUncertaintySelection(baseView, 'calculation', ['reference', 'calculation']);
        expect(toggled.uncertaintyIds).toEqual(['reference', 'calculation']);
        const isolated = isolateUncertaintySelection(viewWithCalc(baseView), 'calculation', ['reference', 'calculation']);
        expect(isolated.uncertaintyIds).toEqual(['calculation']);
        const overlap = summarizeUncertaintyOverlap(withCalc, ['reference', 'calculation']);
        expect(overlap).toEqual({ referenceRows: 4, calculationRows: 4, overlappingRows: 4, bothDisplayed: true });
        expect(summarizeUncertaintyOverlap(withCalc, ['reference']).bothDisplayed).toBe(false);

        const hiddenCalculation = summarizeUncertaintyOverlap(withCalc, ['reference', 'calculation'], ['reference']);
        expect(hiddenCalculation.referenceRows).toBe(4);
        expect(hiddenCalculation.calculationRows).toBe(0);
        expect(hiddenCalculation.overlappingRows).toBe(0);
        expect(hiddenCalculation.bothDisplayed).toBe(false);

        const withZero = {
            ...withCalc,
            reference: { ...withCalc.reference, absoluteStandardUncertainty: [0, 0.2, 0.3, 0.4] },
            calculation: { ...withCalc.calculation, absoluteStandardUncertainty: [0, 0.1, 0.2, 0.3] }
        };
        expect(summarizeUncertaintyOverlap(withZero, ['reference', 'calculation'])).toEqual({
            referenceRows: 3,
            calculationRows: 3,
            overlappingRows: 3,
            bothDisplayed: true
        });
        const allZero = {
            ...withCalc,
            reference: { ...withCalc.reference, absoluteStandardUncertainty: [0, 0, 0, 0] },
            calculation: { ...withCalc.calculation, absoluteStandardUncertainty: [0, 0, 0, 0] }
        };
        expect(summarizeUncertaintyOverlap(allZero, ['reference', 'calculation'])).toEqual({
            referenceRows: 0,
            calculationRows: 0,
            overlappingRows: 0,
            bothDisplayed: false
        });
    });

    it('keeps symlog forward/inverse arithmetic stable for tiny ratios and large constants', () => {
        const cases: readonly (readonly [number, number])[] = [
            [1e-17, 1],
            [1e-15, 1],
            [1e-12, 1e6],
            [1e-9, 1e6],
            [-1e-17, 1],
            [-1e-12, 1e6],
            [1e100, 1],
            [1e100, 1e6]
        ];
        for (const [value, constant] of cases) {
            const transformed = symlogTransform(value, constant);
            expect(transformed).toBeDefined();
            expect(Number.isFinite(transformed as number)).toBe(true);
            expect(transformed).not.toBe(0);
            const inverse = symlogInverse(transformed as number, constant);
            expect(inverse).toBeDefined();
            if (Math.abs(value) < 1) {
                expect(inverse).toBeCloseTo(value, 12);
            } else {
                expect(Math.abs((inverse as number) - value) / Math.abs(value)).toBeLessThan(1e-12);
            }
        }
        expect(transformScaleValue(1e-17, { kind: 'symlog', constant: 1 })).toBeCloseTo(4.342944819032518e-18, 30);
        expect(symlogTransform(0, 1)).toBe(0);
        expect(symlogInverse(0, 1)).toBe(0);
    });

    it('refuses unrepresentable symlog ratio underflow and keeps representable extreme round trips tight', () => {
        for (const [value, constant] of [
            [1e-200, 1e200],
            [1e-300, 1e300],
            [Number.MIN_VALUE, 1],
            [1e-322, 1]
        ] as const) {
            expect(symlogTransform(value, constant)).toBeUndefined();
        }
        const representable: readonly (readonly [number, number])[] = [
            [1e-320, 1],
            [1e-323, 1],
            [1e-320, 1e-300],
            [1e-300, 1],
            [1e-200, 1e100],
            [1e100, 1e6],
            [-Number.MAX_VALUE, 1]
        ];
        for (const [value, constant] of representable) {
            const transformed = symlogTransform(value, constant);
            expect(transformed).toBeDefined();
            expect(Number.isFinite(transformed as number)).toBe(true);
            expect(transformed).not.toBe(0);
            const inverse = symlogInverse(transformed as number, constant);
            expect(inverse).toBeDefined();
            const relativeError = Math.abs((inverse as number) - value) / Math.abs(value);
            expect(relativeError).toBeLessThanOrEqual(1e-9);
        }
        const underflowPlan = planAxis([1e-200, 2e-200, 3e-200], { kind: 'symlog', constant: 1e200 }, 300);
        expect(underflowPlan.ok).toBe(false);
        if (!underflowPlan.ok) {
            expect(underflowPlan.code).toBe('symlog-transform-overflow');
            expect(underflowPlan.message).toMatch(/finite transformed coordinates/i);
            expect(underflowPlan.message).toMatch(/linear or symlog/i);
        }
        const tinyInverse = symlogInverse(Number.MIN_VALUE, 1e200);
        expect(tinyInverse).toBeDefined();
        expect(Number.isFinite(tinyInverse as number)).toBe(true);
        expect(tinyInverse as number).toBeCloseTo(1e200 * Number.MIN_VALUE * Math.LN10, 130);
        expect(symlogInverse(10000, 1)).toBeUndefined();
    });

    it('refuses symlog domains whose extreme finite ratio cannot be inverted instead of substituting zero', () => {
        const refused = planAxis(
            [{ value: Number.MAX_VALUE, series: 'reference', row: 1, role: 'value' }],
            { kind: 'symlog', constant: 1e-300 },
            300,
            undefined,
            { axisId: 'overlay', orientation: 'vertical', maxTickCount: 5 }
        );
        expect(refused.ok).toBe(false);
        if (!refused.ok) {
            expect(refused.message).toMatch(/symlog/i);
            expect(refused.message).toMatch(/linear or symlog|finite/i);
            expect(refused.message).not.toContain('NaN');
        }
        const validMax = planAxis(
            [{ value: -Number.MAX_VALUE }, { value: 0 }, { value: Number.MAX_VALUE }],
            { kind: 'symlog', constant: 1 },
            300,
            undefined,
            { axisId: 'overlay', orientation: 'vertical', maxTickCount: 5 }
        );
        expect(validMax.ok).toBe(true);
        if (validMax.ok) {
            expect(Number.isFinite(validMax.project(Number.MAX_VALUE) as number)).toBe(true);
            expect(validMax.ticks.every((tick) => Number.isFinite(tick.position))).toBe(true);
        }
    });

    it('formats wide-decade log10 ticks cleanly and keeps high precision only when values collide', () => {
        expect(formatNonlinearTickLabels([1e-9, 1e-7, 0.1, 1, 1e8])).toEqual(['1e-9', '1e-7', '0.1', '1', '1e8']);
        const plan = planAxis([1e-8, 1e10], { kind: 'log10' }, 300, undefined, {
            axisId: 'x',
            orientation: 'horizontal',
            maxTickCount: 6,
            tickFontSize: 10
        });
        expect(plan.ok).toBe(true);
        if (!plan.ok) {
            return;
        }
        expect(plan.ticks.some((tick) => tick.value === 1e-9 && tick.label === '1e-9')).toBe(true);
        for (const tick of plan.ticks) {
            expect(tick.label).not.toMatch(/\d{10,}/);
            expect(tick.label).not.toContain('000000000');
        }
        const wide = planAxis([1e-8, 1e10], { kind: 'log10' }, 760, undefined, {
            axisId: 'x',
            orientation: 'horizontal',
            maxTickCount: 8,
            tickFontSize: 10
        });
        expect(wide.ok).toBe(true);
        if (wide.ok) {
            for (const tick of wide.ticks) {
                expect(tick.label).not.toMatch(/1\.000000000|0\.100000000|9\.999999999/);
            }
        }
    });

    it('keeps the symlog zero tick inside collision filtering on short signed axes', () => {
        for (const length of [20, 30]) {
            const plan = planAxis([-100, 0, 100], { kind: 'symlog', constant: 1 }, length, undefined, {
                axisId: 'x',
                orientation: 'horizontal',
                maxTickCount: 4,
                tickFontSize: 10
            });
            expect(plan.ok).toBe(true);
            if (!plan.ok) {
                continue;
            }
            const zero = plan.ticks.find((tick) => tick.value === 0);
            expect(zero).toBeDefined();
            const boxes = plan.ticks.map((tick) => {
                const width = tick.label.length * 10 * 0.72 + 2;
                return { left: tick.position - width / 2, right: tick.position + width / 2 };
            });
            for (let index = 1; index < boxes.length; index += 1) {
                expect(boxes[index].left).toBeGreaterThanOrEqual(boxes[index - 1].right + 4 - 1e-9);
            }
        }
    });
});

function viewWithCalc(view: PlotView): PlotView {
    return { ...view, uncertaintyIds: ['reference', 'calculation'] };
}
