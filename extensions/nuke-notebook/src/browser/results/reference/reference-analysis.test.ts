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
import type { Entry, Meaning, Outcome, ReferenceSeries, CalculationSeries, Row, Series } from './reference-types';
import { analyseReference } from './reference-analysis';
import { mapReferenceSeries, parseReferenceCsv, REFERENCE_CSV_LIMITS } from './reference-csv';
import {
    SYNTHETIC_BINS_CALCULATION_CSV,
    SYNTHETIC_BINS_CALCULATION_DIGEST,
    SYNTHETIC_BINS_MEANING,
    SYNTHETIC_BINS_REFERENCE_CSV,
    SYNTHETIC_BINS_REFERENCE_DIGEST,
    SYNTHETIC_BINS_ROWS,
    SYNTHETIC_POINT_CALCULATION_CSV,
    SYNTHETIC_POINT_CALCULATION_DIGEST,
    SYNTHETIC_POINT_MEANING,
    SYNTHETIC_POINT_REFERENCE_CSV,
    SYNTHETIC_POINT_REFERENCE_DIGEST,
    SYNTHETIC_POINT_ROWS,
    referenceUtf8,
    syntheticCalculationSource,
    syntheticBinsSeries,
    syntheticPointSeries,
    syntheticReferenceSource
} from './reference-fixtures.test-support';

function expectNumber(entry: Entry, expected: number): void {
    expect(entry.value).not.toBeNull();
    if (entry.value === null) {
        throw new Error(`Expected a finite value near ${expected}.`);
    }
    const tolerance = 1e-12 * Math.max(Math.abs(expected), 1e-300);
    expect(Math.abs(entry.value - expected)).toBeLessThanOrEqual(tolerance);
}

function expectMasked(entry: Entry, reason: 'zero-reference' | 'nonfinite-result'): void {
    expect(entry).toEqual({ value: null, reason });
}

function expectRowsClose(actual: readonly Row[], expected: readonly Row[]): void {
    expect(actual).toHaveLength(expected.length);
    expected.forEach((row, index) => {
        expect(actual[index].index).toBe(index);
        if (row.delta.value === null) {
            expectMasked(actual[index].delta, row.delta.reason!);
        } else {
            expectNumber(actual[index].delta, row.delta.value);
        }
        if (row.relative.value === null) {
            expectMasked(actual[index].relative, row.relative.reason!);
        } else {
            expectNumber(actual[index].relative, row.relative.value);
        }
        if (row.ratio.value === null) {
            expectMasked(actual[index].ratio, row.ratio.reason!);
        } else {
            expectNumber(actual[index].ratio, row.ratio.value);
        }
    });
}

function expectFailure<T>(outcome: Outcome<T>): Extract<Outcome<T>, { readonly ok: false }> {
    expect(outcome.ok).toBe(false);
    if (outcome.ok) {
        throw new Error('Expected failure.');
    }
    expect(outcome.issues.length).toBeLessThanOrEqual(REFERENCE_CSV_LIMITS.maxIssues);
    return outcome;
}

function pointSeries(
    role: 'reference',
    values: readonly number[],
    options?: { readonly x?: readonly number[]; readonly meaning?: Meaning }
): ReferenceSeries;
function pointSeries(
    role: 'calculation',
    values: readonly number[],
    options?: { readonly x?: readonly number[]; readonly meaning?: Meaning }
): CalculationSeries;
function pointSeries(
    role: 'reference' | 'calculation',
    values: readonly number[],
    options: { readonly x?: readonly number[]; readonly meaning?: Meaning } = {}
): ReferenceSeries | CalculationSeries {
    const x = options.x ?? values.map((_, index) => index);
    const common = {
        meaning: options.meaning ?? SYNTHETIC_POINT_MEANING,
        grid: { kind: 'points' as const, x },
        values,
        absoluteStandardUncertainty: undefined
    };
    if (role === 'reference') {
        return syntheticPointSeries('reference', common);
    }
    return syntheticPointSeries('calculation', common);
}

function binsSeries(
    role: 'reference',
    options: {
        readonly low?: readonly number[];
        readonly high?: readonly number[];
        readonly values?: readonly number[];
        readonly meaning?: Meaning;
    }
): ReferenceSeries;
function binsSeries(
    role: 'calculation',
    options: {
        readonly low?: readonly number[];
        readonly high?: readonly number[];
        readonly values?: readonly number[];
        readonly meaning?: Meaning;
    }
): CalculationSeries;
function binsSeries(
    role: 'reference' | 'calculation',
    options: {
        readonly low?: readonly number[];
        readonly high?: readonly number[];
        readonly values?: readonly number[];
        readonly meaning?: Meaning;
    }
): ReferenceSeries | CalculationSeries {
    const grid = {
        kind: 'bins' as const,
        low: options.low ?? [1, 2, 4],
        high: options.high ?? [2, 4, 8]
    };
    const common = {
        meaning: options.meaning ?? SYNTHETIC_BINS_MEANING,
        grid,
        values: options.values ?? (role === 'reference' ? [10, 5, 0] : [9, 6, 0]),
        absoluteStandardUncertainty: undefined
    };
    if (role === 'reference') {
        return syntheticBinsSeries('reference', common);
    }
    return syntheticBinsSeries('calculation', common);
}

function meaningWith(overrides: Partial<Meaning>): Meaning {
    return { ...SYNTHETIC_POINT_MEANING, ...overrides };
}

describe('analyseReference goldens', () => {
    it('reproduces the frozen point example with signed, relative, ratio and zero-reference behavior', () => {
        const result = analyseReference(syntheticPointSeries('reference'), syntheticPointSeries('calculation'));
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        expectRowsClose(result.value, SYNTHETIC_POINT_ROWS);
        expect(result.value[1].delta).toEqual({ value: 1 });
        expectMasked(result.value[1].relative, 'zero-reference');
        expectMasked(result.value[1].ratio, 'zero-reference');
        expectNumber(result.value[2].relative, 0.25);
        expectNumber(result.value[2].ratio, 0.75);
        expect(result.value.map((row) => row.index)).toEqual([0, 1, 2, 3]);
    });

    it('reproduces the frozen bins example with uneven weights and a zero reference', () => {
        const result = analyseReference(syntheticBinsSeries('reference'), syntheticBinsSeries('calculation'));
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        expectRowsClose(result.value, SYNTHETIC_BINS_ROWS);
        expectMasked(result.value[2].relative, 'zero-reference');
        expectMasked(result.value[2].ratio, 'zero-reference');
    });

    it('maps and analyses the frozen CSV fixtures end to end', () => {
        const refParsed = parseReferenceCsv(referenceUtf8(SYNTHETIC_POINT_REFERENCE_CSV), {
            leadingComments: false
        });
        const calcParsed = parseReferenceCsv(referenceUtf8(SYNTHETIC_POINT_CALCULATION_CSV), {
            leadingComments: false
        });
        expect(refParsed.ok && calcParsed.ok).toBe(true);
        if (!refParsed.ok || !calcParsed.ok) {
            return;
        }
        const reference = mapReferenceSeries(
            refParsed.value,
            { kind: 'points', x: 0, y: 1, u: 2 },
            syntheticReferenceSource({ digest: SYNTHETIC_POINT_REFERENCE_DIGEST }),
            SYNTHETIC_POINT_MEANING,
            'reference'
        );
        const calculation = mapReferenceSeries(
            calcParsed.value,
            { kind: 'points', x: 0, y: 1 },
            syntheticCalculationSource('csv', { digest: SYNTHETIC_POINT_CALCULATION_DIGEST }),
            SYNTHETIC_POINT_MEANING,
            'calculation'
        );
        expect(reference.ok && calculation.ok).toBe(true);
        if (!reference.ok || !calculation.ok) {
            return;
        }
        const analysed = analyseReference(reference.value, calculation.value);
        expect(analysed.ok).toBe(true);
        if (analysed.ok) {
            expectRowsClose(analysed.value, SYNTHETIC_POINT_ROWS);
        }

        const binsRefParsed = parseReferenceCsv(referenceUtf8(SYNTHETIC_BINS_REFERENCE_CSV), {
            leadingComments: false
        });
        const binsCalcParsed = parseReferenceCsv(referenceUtf8(SYNTHETIC_BINS_CALCULATION_CSV), {
            leadingComments: false
        });
        expect(binsRefParsed.ok && binsCalcParsed.ok).toBe(true);
        if (!binsRefParsed.ok || !binsCalcParsed.ok) {
            return;
        }
        const binsReference = mapReferenceSeries(
            binsRefParsed.value,
            { kind: 'bins', low: 0, high: 1, y: 2, u: 3 },
            syntheticReferenceSource({ digest: SYNTHETIC_BINS_REFERENCE_DIGEST }),
            SYNTHETIC_BINS_MEANING,
            'reference'
        );
        const binsCalculation = mapReferenceSeries(
            binsCalcParsed.value,
            { kind: 'bins', low: 0, high: 1, y: 2 },
            syntheticCalculationSource('csv', { digest: SYNTHETIC_BINS_CALCULATION_DIGEST }),
            SYNTHETIC_BINS_MEANING,
            'calculation'
        );
        expect(binsReference.ok && binsCalculation.ok).toBe(true);
        if (!binsReference.ok || !binsCalculation.ok) {
            return;
        }
        const binsAnalysed = analyseReference(binsReference.value, binsCalculation.value);
        expect(binsAnalysed.ok).toBe(true);
        if (binsAnalysed.ok) {
            expectRowsClose(binsAnalysed.value, SYNTHETIC_BINS_ROWS);
        }
    });
});

describe('analyseReference metadata and grid gates', () => {
    it('compares trimmed NFC metadata case-sensitively and rejects one changed field at a time', () => {
        const trimmed = analyseReference(
            pointSeries('reference', [2], { meaning: meaningWith({ quantity: '  Signal  ', coordinate: 'E\u0301nergie' }) }),
            pointSeries('calculation', [3], { meaning: meaningWith({ quantity: 'Signal', coordinate: 'Énergie' }) })
        );
        expect(trimmed.ok).toBe(true);

        const cases: ReadonlyArray<readonly [Partial<Meaning>, Partial<Meaning>, string]> = [
            [{}, { quantity: 'Signal 2' }, 'compare-quantity-mismatch'],
            [{}, { unit: 'v' }, 'compare-unit-mismatch'],
            [{}, { coordinate: 'time' }, 'compare-coordinate-mismatch'],
            [{}, { coordinateUnit: 'ms' }, 'compare-coordinate-unit-mismatch'],
            [{}, { sampling: 'cell-average' }, 'compare-sampling-mismatch'],
            [{}, { normalization: 'per area' }, 'compare-normalization-mismatch'],
            [{}, { region: 'fuel' }, 'compare-region-mismatch'],
            [{}, { state: 'transient' }, 'compare-state-mismatch'],
            [{ spectral: 'spectral', particle: 'neutron', score: 'flux' }, { spectral: 'non-spectral' }, 'compare-spectral-mismatch'],
            [{ particle: 'neutron' }, {}, 'compare-particle-mismatch'],
            [{ particle: 'neutron', score: 'flux' }, { particle: 'photon', score: 'flux' }, 'compare-particle-mismatch'],
            [{ particle: 'neutron', score: 'flux' }, { particle: 'neutron', score: 'current' }, 'compare-score-mismatch'],
            [{ particle: 'neutron', score: 'flux' }, { particle: 'neutron' }, 'compare-score-mismatch']
        ];
        for (const [referenceMeaning, calculationMeaning, code] of cases) {
            const failure = expectFailure(
                analyseReference(
                    pointSeries('reference', [2], { meaning: meaningWith(referenceMeaning) }),
                    pointSeries('calculation', [3], { meaning: meaningWith(calculationMeaning) })
                )
            );
            expect(failure.issues).toHaveLength(1);
            expect(failure.issues[0].code).toBe(code);
            expect(failure.issues[0].role).toBeUndefined();
        }
    });

    it('reports the first incompatible metadata field before grid problems', () => {
        const failure = expectFailure(
            analyseReference(
                pointSeries('reference', [2, 0, -4, 1e-6]),
                pointSeries('calculation', [3, 1, -3, 8e-7], {
                    x: [0, 1, 3, 4],
                    meaning: meaningWith({ unit: 'v', sampling: 'cell-average' })
                })
            )
        );
        expect(failure.issues[0].code).toBe('compare-unit-mismatch');
    });

    it('does not require paired uncertaintyMeaning equality', () => {
        const reference = syntheticPointSeries('reference');
        const calculation = syntheticPointSeries('calculation', {
            meaning: meaningWith({ uncertaintyMeaning: undefined })
        });
        const result = analyseReference(reference, calculation);
        expect(result.ok).toBe(true);
        if (result.ok) {
            expectRowsClose(result.value, SYNTHETIC_POINT_ROWS);
        }
    });

    it('requires identical grid kinds, row counts and exact coordinates', () => {
        const cellAverage = meaningWith({ sampling: 'cell-average' });
        const kind = expectFailure(
            analyseReference(
                syntheticPointSeries('reference', { meaning: cellAverage }),
                syntheticPointSeries('calculation', {
                    meaning: cellAverage,
                    grid: { kind: 'bins', low: [0, 1, 2, 3], high: [1, 2, 3, 4] }
                })
            )
        );
        expect(kind.issues[0].code).toBe('compare-grid-kind-mismatch');
        expect(kind.issues[0].message.toLowerCase()).toContain('grid');

        const count = expectFailure(analyseReference(syntheticPointSeries('reference'), pointSeries('calculation', [3, 1, -3])));
        expect(count.issues[0].code).toBe('compare-row-count-mismatch');
        expect(count.issues[0].message).toContain('4');
        expect(count.issues[0].message).toContain('3');

        const firstCoordinate = expectFailure(
            analyseReference(
                syntheticPointSeries('reference'),
                syntheticPointSeries('calculation', { grid: { kind: 'points', x: [0, 1, 5, 6] } })
            )
        );
        expect(firstCoordinate.issues).toHaveLength(1);
        expect(firstCoordinate.issues[0].code).toBe('compare-x-mismatch');
        expect(firstCoordinate.issues[0].row).toBe(3);
        expect(firstCoordinate.issues[0].message).toContain('Row 3');

        const firstRow = expectFailure(
            analyseReference(pointSeries('reference', [2, 4], { x: [1, 2] }), pointSeries('calculation', [3, 5], { x: [2, 3] }))
        );
        expect(firstRow.issues[0].code).toBe('compare-x-mismatch');
        expect(firstRow.issues[0].row).toBe(1);
    });

    it('compares both bin edges exactly and reports the first offending edge', () => {
        const high = expectFailure(analyseReference(syntheticBinsSeries('reference'), binsSeries('calculation', { high: [2, 4, 9] })));
        expect(high.issues[0].code).toBe('compare-high-mismatch');
        expect(high.issues[0].row).toBe(3);
        expect(high.issues[0].message).toContain('Row 3');

        const low = expectFailure(
            analyseReference(syntheticBinsSeries('reference'), binsSeries('calculation', { low: [1.5, 2, 4], high: [2, 4, 8] }))
        );
        expect(low.issues[0].code).toBe('compare-low-mismatch');
        expect(low.issues[0].row).toBe(1);

        const first = expectFailure(
            analyseReference(syntheticBinsSeries('reference'), binsSeries('calculation', { low: [1.5, 2, 4], high: [2, 4, 9] }))
        );
        expect(first.issues[0].code).toBe('compare-low-mismatch');
        expect(first.issues[0].row).toBe(1);
    });
});

describe('analyseReference arithmetic', () => {
    it('handles negative references, zero references, all-zero denominators and signed zero', () => {
        const allZero = analyseReference(pointSeries('reference', [0, 0, 0]), pointSeries('calculation', [0, -2, 3]));
        expect(allZero.ok).toBe(true);
        if (allZero.ok) {
            expectNumber(allZero.value[0].delta, 0);
            expectMasked(allZero.value[0].relative, 'zero-reference');
            expectMasked(allZero.value[0].ratio, 'zero-reference');
            expectNumber(allZero.value[1].delta, -2);
            expectMasked(allZero.value[1].relative, 'zero-reference');
            expectMasked(allZero.value[1].ratio, 'zero-reference');
            expectNumber(allZero.value[2].delta, 3);
            expectMasked(allZero.value[2].ratio, 'zero-reference');
        }

        const signedZero = analyseReference(pointSeries('reference', [-2]), pointSeries('calculation', [0]));
        expect(signedZero.ok).toBe(true);
        if (signedZero.ok) {
            expectNumber(signedZero.value[0].delta, 2);
            expectNumber(signedZero.value[0].relative, 1);
            expect(signedZero.value[0].ratio).toEqual({ value: 0 });
            expect(Object.is(signedZero.value[0].ratio.value, 0)).toBe(true);
        }

        const negative = analyseReference(pointSeries('reference', [-4]), pointSeries('calculation', [-3]));
        expect(negative.ok).toBe(true);
        if (negative.ok) {
            expectNumber(negative.value[0].delta, 1);
            expectNumber(negative.value[0].relative, 0.25);
            expectNumber(negative.value[0].ratio, 0.75);
        }
    });

    it('handles tiny nonzero references without treating them as zero', () => {
        const result = analyseReference(pointSeries('reference', [1e-300]), pointSeries('calculation', [3e-300]));
        expect(result.ok).toBe(true);
        if (result.ok) {
            expectNumber(result.value[0].delta, 2e-300);
            expectNumber(result.value[0].relative, 2);
            expectNumber(result.value[0].ratio, 3);
        }
    });

    it('masks overflowing delta, relative and ratio independently with their reasons', () => {
        const result = analyseReference(
            pointSeries('reference', [Number.MIN_VALUE, -Number.MAX_VALUE]),
            pointSeries('calculation', [Number.MAX_VALUE, Number.MAX_VALUE])
        );
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        expectNumber(result.value[0].delta, Number.MAX_VALUE);
        expectMasked(result.value[0].relative, 'nonfinite-result');
        expectMasked(result.value[0].ratio, 'nonfinite-result');
        expectMasked(result.value[1].delta, 'nonfinite-result');
        expectMasked(result.value[1].relative, 'nonfinite-result');
        expectNumber(result.value[1].ratio, -1);
    });

    it('revalidates independently constructed series and rejects invalid roles and inputs', () => {
        const nonfiniteValue = expectFailure(
            analyseReference(
                syntheticPointSeries('reference', {
                    values: [NaN, 0, -4, 1e-6],
                    absoluteStandardUncertainty: undefined
                }),
                syntheticPointSeries('calculation')
            )
        );
        expect(nonfiniteValue.issues.map((issue) => issue.code)).toContain('series-value-nonfinite');
        expect(nonfiniteValue.issues[0].role).toBe('reference');
        expect(nonfiniteValue.issues[0].row).toBe(1);

        const nonfiniteEndpoint = expectFailure(
            analyseReference(
                syntheticPointSeries('reference'),
                syntheticPointSeries('calculation', { grid: { kind: 'points', x: [0, 1, Infinity, 3] } })
            )
        );
        expect(nonfiniteEndpoint.issues.map((issue) => issue.code)).toContain('grid-point-nonfinite');
        expect(nonfiniteEndpoint.issues[0].role).toBe('calculation');
        expect(nonfiniteEndpoint.issues[0].row).toBe(3);

        const missingMeaning = expectFailure(
            analyseReference(
                syntheticPointSeries('reference', { meaning: meaningWith({ uncertaintyMeaning: undefined }) }),
                syntheticPointSeries('calculation')
            )
        );
        expect(missingMeaning.issues.map((issue) => issue.code)).toContain('uncertainty-meaning-required');
        expect(missingMeaning.issues[0].role).toBe('reference');

        const badSource = expectFailure(
            analyseReference(
                {
                    ...syntheticPointSeries('reference'),
                    source: { ...syntheticReferenceSource(), evidence: 'simulation' }
                } as unknown as Series,
                syntheticPointSeries('calculation')
            )
        );
        expect(badSource.issues.map((issue) => issue.code)).toContain('source-evidence-invalid');

        const swapped = expectFailure(analyseReference(syntheticPointSeries('calculation'), syntheticPointSeries('reference')));
        expect(swapped.issues.map((issue) => issue.code)).toContain('compare-role-mismatch');

        const cellAverage = meaningWith({ sampling: 'cell-average' });
        const gridKind = expectFailure(
            analyseReference(
                syntheticPointSeries('reference', {
                    meaning: cellAverage,
                    grid: { kind: 'bins', low: [1, 2, 4], high: [2, 4, 8] },
                    values: [2, 0, -4],
                    absoluteStandardUncertainty: undefined
                }),
                pointSeries('calculation', [3, 1, -3], { meaning: cellAverage })
            )
        );
        expect(gridKind.issues.map((issue) => issue.code)).toContain('compare-grid-kind-mismatch');

        const incompatible = expectFailure(
            analyseReference(
                syntheticPointSeries('reference', { meaning: meaningWith({ sampling: 'bin-integral' }) }),
                syntheticPointSeries('calculation')
            )
        );
        expect(incompatible.issues.map((issue) => issue.code)).toContain('grid-sampling-incompatible');
        expect(incompatible.issues[0].role).toBe('reference');

        const cellAveragePoints = analyseReference(
            pointSeries('reference', [2], { meaning: cellAverage }),
            pointSeries('calculation', [3], { meaning: cellAverage })
        );
        expect(cellAveragePoints.ok).toBe(true);
        const binsCellAverageMeaning: Meaning = { ...SYNTHETIC_BINS_MEANING, sampling: 'cell-average' };
        const cellAverageBins = analyseReference(
            syntheticBinsSeries('reference', { meaning: binsCellAverageMeaning }),
            syntheticBinsSeries('calculation', { meaning: binsCellAverageMeaning })
        );
        expect(cellAverageBins.ok).toBe(true);
        if (cellAverageBins.ok) {
            expectRowsClose(cellAverageBins.value, SYNTHETIC_BINS_ROWS);
        }
    });
});
