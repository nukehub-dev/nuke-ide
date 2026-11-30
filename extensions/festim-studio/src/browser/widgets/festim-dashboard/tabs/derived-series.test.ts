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
import type { FestimExport } from '../../../../common/festim-state-schema';
import {
    buildDerivedSourceCandidates,
    derivedSeriesCsvFileName,
    derivedSeriesRecord,
    evaluateDerivedSeries,
    evaluatePersistedDerivedSeries,
    formatDerivedSeriesCsv,
    nextDerivedSeriesId,
    parseCsvColumns,
    sanitizeDerivedIdentifier,
    type FestimDerivedSeriesSourceInput,
    type FestimDerivedSeriesSuccess
} from './derived-series';

function source(name: string, csv: string, overrides: Partial<FestimDerivedSeriesSourceInput> = {}): FestimDerivedSeriesSourceInput {
    return {
        name,
        filename: `${name}.csv`,
        csv,
        ...overrides
    };
}

function success(result: ReturnType<typeof evaluateDerivedSeries>): FestimDerivedSeriesSuccess {
    expect(result.ok).toBe(true);
    if (!result.ok) {
        throw new Error(result.errors.join(' '));
    }
    return result;
}

function failure(result: ReturnType<typeof evaluateDerivedSeries>): string {
    expect(result.ok).toBe(false);
    if (result.ok) {
        throw new Error('expected the evaluation to fail');
    }
    return result.errors.join(' ');
}

describe('parseCsvColumns', () => {
    it('reads a FESTIM t(s) header and headerless whitespace data', () => {
        expect(parseCsvColumns('t(s),H flux\n0,1\n1,3\n')).toEqual({
            columns: [
                {
                    name: 'H flux',
                    points: [
                        { t: 0, y: 1 },
                        { t: 1, y: 3 }
                    ]
                }
            ],
            errors: []
        });
        expect(parseCsvColumns('0 1\n1 3\n', 'inventory').columns[0]).toEqual({
            name: 'inventory',
            points: [
                { t: 0, y: 1 },
                { t: 1, y: 3 }
            ]
        });
    });

    it('reads multi-column, quoted, semicolon, and tab files', () => {
        const multi = parseCsvColumns('t(s),left,right\n0,1,10\n1,2,20\n');
        expect(multi.columns.map((column) => column.name)).toEqual(['left', 'right']);
        expect(multi.columns[1].points).toEqual([
            { t: 0, y: 10 },
            { t: 1, y: 20 }
        ]);
        expect(parseCsvColumns('"t(s)","H"\n"0","1.5"\n"1","2.5"\n').columns[0].points).toEqual([
            { t: 0, y: 1.5 },
            { t: 1, y: 2.5 }
        ]);
        expect(parseCsvColumns('t(s);H\n0;1\n1;2\n').columns[0].points).toEqual([
            { t: 0, y: 1 },
            { t: 1, y: 2 }
        ]);
        expect(parseCsvColumns('t(s)\tH\n0\t1\n1\t2\n').columns[0].points).toEqual([
            { t: 0, y: 1 },
            { t: 1, y: 2 }
        ]);
    });

    it('skips blank and non-finite cells without inventing samples', () => {
        const parsed = parseCsvColumns('t(s),left,right\n0,1,\n1,NaN,4\n2,3,Infinity\n');
        expect(parsed.columns).toEqual([
            {
                name: 'left',
                points: [
                    { t: 0, y: 1 },
                    { t: 2, y: 3 }
                ]
            }
        ]);
        expect(parsed.errors).toContain('Column "right" has fewer than two finite samples.');
    });

    it('rejects duplicate headers, short columns, duplicate time, and non-monotonic time', () => {
        expect(parseCsvColumns('t(s),H,H\n0,1,2\n1,3,4\n').errors[0]).toContain('repeats the column name "H"');
        expect(parseCsvColumns('t(s),H\n0,1\n').errors[0]).toContain('fewer than two finite samples');
        expect(parseCsvColumns('t(s),H\n0,1\n1,2\n1,3\n').errors[0]).toContain('repeats the time sample');
        expect(parseCsvColumns('t(s),H\n0,1\n2,2\n1,3\n').errors[0]).toContain('not monotonically increasing');
        expect(parseCsvColumns('').errors[0]).toContain('empty');
    });
});

describe('evaluateDerivedSeries', () => {
    it('sums the TDS left and right desorption fluxes on an identical grid', () => {
        const result = success(
            evaluateDerivedSeries({
                name: 'Total desorption flux',
                expression: 'left_flux + right_flux',
                sources: [
                    source('left_flux', 't(s),left\n0,1\n1,2\n2,3\n', { unit: 'particles/m²/s' }),
                    source('right_flux', 't(s),right\n0,10\n1,20\n2,30\n', { unit: 'particles/m²/s' })
                ]
            })
        );
        expect(result.series.points).toEqual([
            { t: 0, y: 11 },
            { t: 1, y: 22 },
            { t: 2, y: 33 }
        ]);
        expect(result.series.alignment).toEqual('exact');
        expect(result.series.unit).toEqual('particles/m²/s');
        expect(result.series.suggestedUnit).toEqual('particles/m²/s');
        expect(result.series.latest).toEqual(33);
        expect(result.series.sources.map((entry) => entry.name)).toEqual(['left_flux', 'right_flux']);
    });

    it('computes the barrier permeation reduction factor without a unit', () => {
        const result = success(
            evaluateDerivedSeries({
                name: 'PRF',
                expression: 'no_barrier / barrier',
                sources: [
                    source('no_barrier', 't(s),flux\n0,100\n1,100\n2,100\n', { unit: 'particles/m²/s' }),
                    source('barrier', 't(s),flux\n0,10\n0.5,10\n1,10\n1.5,10\n2,10\n', { unit: 'particles/m²/s' })
                ]
            })
        );
        expect(result.series.points.map((point) => point.y)).toEqual([10, 10, 10, 10, 10]);
        expect(result.series.unit).toBeUndefined();
        expect(result.series.alignment).toEqual('interpolated');
    });

    it('interpolates a superset grid and never extrapolates', () => {
        const result = success(
            evaluateDerivedSeries({
                name: 'sum',
                expression: 'A + B',
                sources: [source('A', 't(s),A\n0,0\n1,10\n2,20\n'), source('B', 't(s),B\n0.5,5\n1,10\n1.5,15\n')]
            })
        );
        expect(result.series.points).toEqual([
            { t: 0.5, y: 10 },
            { t: 1, y: 20 },
            { t: 1.5, y: 30 }
        ]);
    });

    it('honors precedence, parentheses, unary minus, and allowed functions', () => {
        const sources = [source('A', 't(s),A\n0,1\n1,2\n'), source('B', 't(s),B\n0,3\n1,4\n')];
        const evaluate = (expression: string): number[] =>
            success(evaluateDerivedSeries({ name: 'x', expression, sources })).series.points.map((point) => point.y);
        expect(evaluate('A + B * 2')).toEqual([7, 10]);
        expect(evaluate('(A + B) * 2')).toEqual([8, 12]);
        expect(evaluate('-A + abs(B)')).toEqual([2, 2]);
        expect(evaluate('min(A, B) + max(A, B)')).toEqual([4, 6]);
        expect(evaluate('2 * A + 0.5')).toEqual([2.5, 4.5]);
    });

    it('treats a numeric literal divisor as a unit-preserving scale', () => {
        const result = success(
            evaluateDerivedSeries({
                name: 'half',
                expression: 'flux / 2',
                sources: [source('flux', 't(s),flux\n0,2\n1,4\n', { unit: 'atoms' })]
            })
        );
        expect(result.series.unit).toEqual('atoms');
        expect(result.series.points.map((point) => point.y)).toEqual([1, 2]);
    });

    it('reports unknown names with the available series', () => {
        const message = failure(
            evaluateDerivedSeries({
                name: 'sum',
                expression: 'left_flux + missing',
                sources: [source('left_flux', 't(s),left\n0,1\n1,2\n'), source('right_flux', 't(s),right\n0,3\n1,4\n')]
            })
        );
        expect(message).toContain('Unknown series "missing"');
        expect(message).toContain('left_flux, right_flux');
    });

    it('reports missing columns with the available column names', () => {
        const message = failure(
            evaluateDerivedSeries({
                name: 'sum',
                expression: 'left_flux',
                sources: [source('left_flux', 't(s),right\n0,1\n1,2\n', { column: 'left' })]
            })
        );
        expect(message).toContain('Source "left_flux" is missing column "left"');
        expect(message).toContain('Available columns: "right"');
    });

    it('rejects a non-numeric column selection', () => {
        const message = failure(
            evaluateDerivedSeries({
                name: 'sum',
                expression: 'left_flux',
                sources: [source('left_flux', 't(s),left,bad\n0,1,oops\n1,2,oops\n', { column: 'bad' })]
            })
        );
        expect(message).toContain('Column "bad" has fewer than two finite samples');
    });

    it('rejects divide-by-zero and overflow instead of returning NaN or Infinity', () => {
        const zero = failure(
            evaluateDerivedSeries({
                name: 'ratio',
                expression: 'A / B',
                sources: [source('A', 't(s),A\n0,1\n1,2\n'), source('B', 't(s),B\n0,1\n1,0\n')]
            })
        );
        expect(zero).toContain('Division by zero at t = 1');

        const overflow = failure(
            evaluateDerivedSeries({
                name: 'square',
                expression: 'A * A',
                sources: [source('A', 't(s),A\n0,1\n1,1e200\n')]
            })
        );
        expect(overflow).toContain('non-finite value at t = 1');
    });

    it('rejects empty, constant, malformed, and over-deep expressions', () => {
        expect(failure(evaluateDerivedSeries({ name: 'x', expression: '', sources: [] }))).toContain('Enter an expression');
        expect(failure(evaluateDerivedSeries({ name: 'x', expression: '2 + 3', sources: [] }))).toContain(
            'must reference at least one CSV series'
        );
        expect(failure(evaluateDerivedSeries({ name: 'x', expression: 'A +', sources: [source('A', 't(s),A\n0,1\n1,2\n')] }))).toContain(
            'ends unexpectedly'
        );
        expect(
            failure(
                evaluateDerivedSeries({
                    name: 'x',
                    expression: `${'('.repeat(40)}A${')'.repeat(40)}`,
                    sources: [source('A', 't(s),A\n0,1\n1,2\n')]
                })
            )
        ).toContain('nested deeper');
        expect(
            failure(evaluateDerivedSeries({ name: 'x', expression: 'mean(A)', sources: [source('A', 't(s),A\n0,1\n1,2\n')] }))
        ).toContain('Unknown function "mean"');
    });

    it('rejects non-overlapping or single-point time ranges', () => {
        expect(
            failure(
                evaluateDerivedSeries({
                    name: 'sum',
                    expression: 'A + B',
                    sources: [source('A', 't(s),A\n0,1\n1,2\n'), source('B', 't(s),B\n10,3\n11,4\n')]
                })
            )
        ).toContain('share no plotted interval');
        expect(
            failure(
                evaluateDerivedSeries({
                    name: 'sum',
                    expression: 'A + B',
                    sources: [source('A', 't(s),A\n0,1\n1,2\n'), source('B', 't(s),B\n1,3\n2,4\n')]
                })
            )
        ).toContain('share no plotted interval');
    });

    it('reports duplicate source identifiers', () => {
        expect(
            failure(
                evaluateDerivedSeries({
                    name: 'sum',
                    expression: 'A + A',
                    sources: [source('A', 't(s),A\n0,1\n1,2\n'), source('A', 't(s),A\n0,3\n1,4\n')]
                })
            )
        ).toContain('used more than once');
    });

    it('keeps only referenced sources and applies an explicit unit over the suggestion', () => {
        const result = success(
            evaluateDerivedSeries({
                name: 'ratio',
                unit: '1',
                expression: 'A / B',
                sources: [
                    source('A', 't(s),A\n0,10\n1,20\n', { unit: 'atoms' }),
                    source('B', 't(s),B\n0,2\n1,4\n', { unit: 'atoms' }),
                    source('unused', 't(s),U\n0,1\n1,2\n')
                ]
            })
        );
        expect(result.series.unit).toEqual('1');
        expect(result.series.sources.map((entry) => entry.name)).toEqual(['A', 'B']);
        expect(result.series.points.map((point) => point.y)).toEqual([5, 5]);
    });
});

describe('derived source catalog and persistence', () => {
    const exports = [
        { id: 1, kind: 'SurfaceFlux', name: 'left flux', filename: 'left.csv' },
        { id: 2, kind: 'SurfaceFlux', name: 'right flux', filename: 'right.csv' },
        { id: 3, kind: 'SurfaceFlux', name: 'flux bundle', filename: 'bundle.csv' },
        { id: 4, kind: 'Profile1D', name: 'depth profile', filename: 'profile.csv' }
    ] as FestimExport[];
    const artifacts = [
        { path: '/run/left.csv', csv: 't(s),left\n0,1\n1,2\n' },
        { path: '/run/right.csv', csv: 't(s),right\n0,10\n1,20\n' },
        { path: '/run/bundle.csv', csv: 't(s),left,right\n0,1,10\n1,2,20\n' },
        { path: '/run/profile.csv', csv: 'x,value\n0,1\n1,2\n' }
    ];

    it('builds unique identifiers from authored names and multi-column headers', () => {
        const candidates = buildDerivedSourceCandidates(exports, artifacts);
        expect(candidates.map((candidate) => candidate.name)).toEqual(['left_flux', 'right_flux', 'flux_bundle_left', 'flux_bundle_right']);
        expect(candidates[0].unit).toEqual('particles/m²/s');
        expect(candidates[2].column).toEqual('left');
        expect(candidates[2].label).toEqual('flux bundle · left');
    });

    it('re-evaluates a recorded series from the loaded artifacts and reports missing files', () => {
        const candidates = buildDerivedSourceCandidates(exports, artifacts);
        const evaluation = success(
            evaluateDerivedSeries({
                name: 'Total flux',
                expression: 'left_flux + right_flux',
                sources: candidates.slice(0, 2).map((candidate) => ({
                    name: candidate.name,
                    label: candidate.label,
                    ...(candidate.exportId !== undefined ? { exportId: candidate.exportId } : {}),
                    filename: candidate.filename,
                    ...(candidate.column !== undefined ? { column: candidate.column } : {}),
                    ...(candidate.unit !== undefined ? { unit: candidate.unit } : {}),
                    csv: candidate.csv
                }))
            })
        );
        const record = derivedSeriesRecord(evaluation.series, nextDerivedSeriesId([]));
        expect(nextDerivedSeriesId([record])).toBe(2);
        const replay = evaluatePersistedDerivedSeries(record, candidates);
        expect(replay.ok).toBe(true);
        if (replay.ok) {
            expect(replay.series.points.map((point) => point.y)).toEqual([11, 22]);
            expect(replay.series.unit).toEqual('particles/m²/s');
        }
        const missing = evaluatePersistedDerivedSeries(record, []);
        expect(missing.ok).toBe(false);
        if (!missing.ok) {
            expect(missing.errors[0]).toContain('not loaded');
        }
    });

    it('formats a portable CSV and a safe download name', () => {
        const csv = formatDerivedSeriesCsv({ name: 'Total, flux', unit: 'particles/m²/s' }, [
            { t: 0, y: 1 },
            { t: 1, y: 2 }
        ]);
        expect(csv).toEqual('t(s),"Total, flux (particles/m²/s)"\n0,1\n1,2\n');
        expect(derivedSeriesCsvFileName('Total flux / left+right')).toEqual('Total-flux-left-right.csv');
        expect(derivedSeriesCsvFileName('   ')).toEqual('derived-series.csv');
    });

    it('sanitizes identifiers without producing reserved-looking names', () => {
        expect(sanitizeDerivedIdentifier('left flux')).toEqual('left_flux');
        expect(sanitizeDerivedIdentifier('2 fast')).toEqual('_2_fast');
        expect(sanitizeDerivedIdentifier('  ')).toEqual('series');
    });
});
