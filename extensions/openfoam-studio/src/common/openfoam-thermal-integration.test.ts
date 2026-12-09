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
import type { OpenFOAMThermalEnergyRequest, OpenFOAMThermalPowerSeries } from './openfoam-thermal-integration';
import {
    compositeTrapezoidJ,
    thermalEnergyBudgetCadenceFromSeries,
    thermalEnergyBudgetEvidenceJson,
    thermalEnergyBudgetFromRequest,
    thermalEnergyBudgetFromSeries,
    thermalEnergyBudgetReportEvidence,
    thermalEnergyBudgetStatusLabel
} from './openfoam-thermal-integration';

const FROM = { id: '0', value: 0, unit: 's' as const };
const TO = { id: '10', value: 10, unit: 's' as const };

function samples(values: readonly [number, number][], duplicateAt?: number): { timeS: number; valueW: number }[] {
    const result = values.map(([timeS, valueW]) => ({ timeS, valueW }));
    if (duplicateAt !== undefined) {
        const entry = result.find((sample) => sample.timeS === duplicateAt);
        if (entry !== undefined) {
            result.push({ ...entry });
        }
    }
    return result;
}

function boundary(
    id: string,
    region: string,
    values: readonly [number, number][],
    options: Partial<OpenFOAMThermalPowerSeries> = {}
): OpenFOAMThermalPowerSeries {
    return {
        id,
        kind: 'external-boundary',
        region,
        patch: 'wall',
        unit: 'W',
        source: 'wallHeatFlux history ' + id,
        samples: samples(values),
        ...options
    };
}

function source(region: string, basis = 'No fvOptions source is configured.'): OpenFOAMThermalPowerSeries {
    return {
        id: 'source:' + region,
        kind: 'volumetric-source',
        region,
        unit: 'W',
        source: 'fvOptions inspection',
        zeroBasis: basis,
        samples: []
    };
}

function insulated(region: string, basis?: string): OpenFOAMThermalPowerSeries {
    return {
        id: 'insulated:' + region,
        kind: 'insulated',
        region,
        patch: 'sides',
        unit: 'W',
        source: 'T boundary condition',
        ...(basis === undefined ? {} : { zeroBasis: basis }),
        samples: []
    };
}

function inventory(region: string, fromJ: number, toJ: number) {
    return {
        region,
        from: { write: FROM, energyJ: fromJ, method: 'volume integral of rho Cp T', source: '0/' + region + '/T' },
        to: { write: TO, energyJ: toJ, method: 'volume integral of rho Cp T', source: '10/' + region + '/T' }
    };
}

function request(overrides: Partial<OpenFOAMThermalEnergyRequest> = {}): OpenFOAMThermalEnergyRequest {
    return {
        scope: { kind: 'region', region: 'a', regions: ['a'] },
        interval: { from: FROM, to: TO },
        cadence: { maxStepS: 5, basis: 'synthetic histories at 1–3 s spacing' },
        terms: [
            boundary('boundary:a:wall', 'a', [
                [0, 100],
                [1, 90],
                [2, 80],
                [4, 60],
                [7, 30],
                [10, 0]
            ]),
            source('a')
        ],
        inventories: [inventory('a', 1000, 1500)],
        tolerance: { absoluteJoules: 1e-9, relativeFraction: 0 },
        source: 'synthetic integration fixture',
        ...overrides
    };
}

describe('thermalEnergyBudgetFromRequest', () => {
    it('integrates nonuniform signed power and deduplicates identical restarts', () => {
        const budget = thermalEnergyBudgetFromRequest(
            request({
                terms: [
                    boundary(
                        'boundary:a:wall',
                        'a',
                        [
                            [0, 100],
                            [1, 90],
                            [2, 80],
                            [4, 60],
                            [7, 30],
                            [10, 0]
                        ],
                        {
                            samples: samples(
                                [
                                    [0, 100],
                                    [1, 90],
                                    [2, 80],
                                    [4, 60],
                                    [7, 30],
                                    [10, 0]
                                ],
                                4
                            )
                        }
                    ),
                    source('a')
                ]
            })
        );
        const term = budget.terms.find((entry) => entry.id === 'boundary:a:wall');
        expect(term?.valueJ).toBeCloseTo(500, 9);
        expect(term?.sampleCount).toBe(6);
        expect(term?.largestSpacingS).toBe(3);
        expect(term?.coveredFraction).toBe(1);
        expect(term?.method).toBe('composite-trapezoidal');
        expect(budget.coverage.state).toBe('complete');
        expect(budget.coverage.method).toBe('composite-trapezoidal');
        expect(budget.coverage.sampleCount).toBe(6);
        expect(budget.coverage.largestSpacingS).toBe(3);
        expect(budget.totals.storageJ.deltaUJ).toBeCloseTo(500, 9);
        expect(budget.totals.storageJ.releaseJ).toBeCloseTo(-500, 9);
        expect(budget.totals.residualJ.verdict).toBe('passed');
        expect(budget.totals.residualJ.valueJ).toBeCloseTo(0, 9);
        expect(budget.interval.durationS).toBe(10);
        expect(thermalEnergyBudgetStatusLabel(budget)).toBe('Complete and balanced');
        expect(thermalEnergyBudgetEvidenceJson(budget)).toBe(thermalEnergyBudgetEvidenceJson(budget));
        expect(thermalEnergyBudgetEvidenceJson(budget)).toContain('"unit": "J"');
        const report = thermalEnergyBudgetReportEvidence(budget);
        expect(report.totals.residualJ.verdict).toBe('passed');
        expect(report.terms.every((entry) => entry.unit === 'J')).toBe(true);
        expect(report.coverage.method).toBe('composite-trapezoidal');
    });

    it('keeps a declared structural zero with a recorded basis', () => {
        const budget = thermalEnergyBudgetFromRequest(
            request({
                terms: [
                    boundary('boundary:a:wall', 'a', [
                        [0, 100],
                        [5, 50],
                        [10, 0]
                    ]),
                    source('a', 'No fvOptions source exists in this region.'),
                    insulated('a', 'The sides patch uses a zeroGradient temperature condition.')
                ],
                inventories: [inventory('a', 0, 500)]
            })
        );
        expect(budget.coverage.state).toBe('complete');
        const zero = budget.terms.find((entry) => entry.kind === 'insulated');
        expect(zero?.state).toBe('zero');
        expect(zero?.method).toBe('declared-zero');
        expect(zero?.zeroBasis).toContain('zeroGradient');
        expect(budget.totals.residualJ.verdict).toBe('passed');
    });

    it('rejects a missing endpoint, a long uncovered gap, and a conflicting duplicate', () => {
        const missing = thermalEnergyBudgetFromRequest(
            request({
                terms: [
                    boundary('boundary:a:wall', 'a', [
                        [0, 10],
                        [2, 8],
                        [4, 6],
                        [8, 2]
                    ]),
                    source('a')
                ]
            })
        );
        expect(missing.coverage.state).toBe('incomplete');
        expect(missing.gaps.map((gap) => gap.id)).toContain('term-endpoints:boundary:a:wall');
        expect(missing.totals.residualJ.verdict).toBe('unavailable');
        expect(thermalEnergyBudgetStatusLabel(missing)).toBe('Incomplete coverage');

        const gap = thermalEnergyBudgetFromRequest(
            request({
                terms: [
                    boundary('boundary:a:wall', 'a', [
                        [0, 10],
                        [1, 9],
                        [9, 1],
                        [10, 0]
                    ]),
                    source('a')
                ]
            })
        );
        expect(gap.coverage.state).toBe('incomplete');
        expect(gap.coverage.gaps.some((entry) => entry.fromS === 1 && entry.toS === 9)).toBe(true);

        const conflict = thermalEnergyBudgetFromRequest(
            request({
                terms: [
                    boundary('boundary:a:wall', 'a', [
                        [0, 10],
                        [5, 5],
                        [5, 4],
                        [10, 0]
                    ]),
                    source('a')
                ]
            })
        );
        expect(conflict.gaps.map((entry) => entry.id)).toContain('term-conflict:boundary:a:wall');
        expect(conflict.totals.residualJ.verdict).toBe('unavailable');
    });

    it('rejects unknown power units, non-finite samples, and a foreign region', () => {
        const unit = thermalEnergyBudgetFromRequest(
            request({
                terms: [{ ...boundary('boundary:a:wall', 'a', []), unit: 'J' as 'W', samples: [] }, source('a')],
                inventories: [inventory('a', 0, 0)]
            })
        );
        expect(unit.gaps.map((entry) => entry.id)).toContain('term-unit:boundary:a:wall');

        const nonFinite = thermalEnergyBudgetFromRequest(
            request({
                terms: [
                    boundary('boundary:a:wall', 'a', [
                        [0, 10],
                        [5, Number.NaN],
                        [10, 0]
                    ]),
                    source('a')
                ]
            })
        );
        expect(nonFinite.gaps.map((entry) => entry.id)).toContain('term-non-finite:boundary:a:wall');

        const foreign = thermalEnergyBudgetFromRequest(
            request({
                terms: [
                    boundary('boundary:a:wall', 'a', [
                        [0, 10],
                        [10, 0]
                    ]),
                    { ...source('ghost'), id: 'source:ghost' }
                ],
                inventories: [inventory('a', 0, 50)]
            })
        );
        expect(foreign.gaps.map((entry) => entry.id)).toContain('term-region:source:ghost');
        expect(foreign.coverage.state).toBe('incomplete');
    });

    it('requires a recorded basis for a structural zero', () => {
        const withoutBasis = thermalEnergyBudgetFromRequest(
            request({
                terms: [
                    boundary('boundary:a:wall', 'a', [
                        [0, 100],
                        [10, 0]
                    ]),
                    source('a'),
                    insulated('a')
                ],
                inventories: [inventory('a', 0, 500)]
            })
        );
        expect(withoutBasis.gaps.map((entry) => entry.id)).toContain('zero-basis:insulated:a');
        expect(withoutBasis.coverage.state).toBe('incomplete');
    });

    it('cancels a paired interface for a whole case but still checks both sides', () => {
        const terms = [
            boundary('boundary:a:wall', 'a', [
                [0, 5],
                [10, 5]
            ]),
            boundary('boundary:b:wall', 'b', [
                [0, -5],
                [10, -5]
            ]),
            boundary(
                'boundary:a:interface',
                'a',
                [
                    [0, 1],
                    [10, 1]
                ],
                { kind: 'interface', patch: 'a_to_b', pairId: 'a-b' }
            ),
            boundary(
                'boundary:b:interface',
                'b',
                [
                    [0, -1],
                    [10, -1]
                ],
                { kind: 'interface', patch: 'b_to_a', pairId: 'a-b' }
            ),
            source('a'),
            source('b')
        ];
        const consistent = thermalEnergyBudgetFromRequest(
            request({
                scope: { kind: 'whole-case', regions: ['a', 'b'] },
                cadence: { maxStepS: 10, basis: 'synthetic constant histories at the endpoints' },
                terms,
                inventories: [inventory('a', 0, 0), inventory('b', 0, 0)],
                interfaceTolerance: { absoluteJoules: 1e-6, relativeFraction: 0 }
            })
        );
        expect(consistent.coverage.state).toBe('complete');
        expect(consistent.interfaceChecks).toHaveLength(1);
        expect(consistent.interfaceChecks[0].state).toBe('passed');
        expect(consistent.terms.filter((entry) => entry.kind === 'interface').every((entry) => !entry.counted)).toBe(true);
        expect(consistent.totals.residualJ.verdict).toBe('passed');
        expect(consistent.totals.residualJ.valueJ).toBeCloseTo(0, 9);
        expect(consistent.totals.boundaryJ.valueJ).toBeCloseTo(0, 9);

        const inconsistent = thermalEnergyBudgetFromRequest(
            request({
                scope: { kind: 'whole-case', regions: ['a', 'b'] },
                cadence: { maxStepS: 10, basis: 'synthetic constant histories at the endpoints' },
                terms: terms.map((entry) =>
                    entry.id === 'boundary:b:interface'
                        ? {
                              ...entry,
                              samples: samples([
                                  [0, -0.5],
                                  [10, -0.5]
                              ])
                          }
                        : entry
                ),
                inventories: [inventory('a', 0, 0), inventory('b', 0, 0)],
                interfaceTolerance: { absoluteJoules: 0.1, relativeFraction: 0 }
            })
        );
        expect(inconsistent.interfaceChecks[0].state).toBe('failed');
        expect(inconsistent.gaps.map((entry) => entry.id)).toContain('interface-imbalance:a-b');
        expect(inconsistent.totals.residualJ.verdict).toBe('unavailable');
    });

    it('keeps incomplete inventory coverage separate from a residual failure', () => {
        const incomplete = thermalEnergyBudgetFromRequest(
            request({
                scope: { kind: 'whole-case', regions: ['a', 'b'] },
                terms: [
                    boundary('boundary:a:wall', 'a', [
                        [0, 1],
                        [10, 1]
                    ]),
                    boundary('boundary:b:wall', 'b', [
                        [0, -1],
                        [10, -1]
                    ]),
                    source('a'),
                    source('b')
                ],
                inventories: [inventory('a', 0, 0)]
            })
        );
        expect(incomplete.gaps.map((entry) => entry.id)).toContain('storage-region');
        expect(incomplete.coverage.state).toBe('incomplete');
        expect(incomplete.totals.residualJ.verdict).toBe('unavailable');
    });

    it('fails a complete budget when the integrated energy contradicts storage', () => {
        const failed = thermalEnergyBudgetFromRequest(
            request({
                terms: [
                    boundary('boundary:a:wall', 'a', [
                        [0, 0],
                        [5, 100],
                        [10, 0]
                    ]),
                    source('a')
                ],
                inventories: [inventory('a', 1000, 1000)],
                tolerance: { absoluteJoules: 1, relativeFraction: 0 }
            })
        );
        expect(failed.coverage.state).toBe('complete');
        expect(failed.totals.residualJ.state).toBe('available');
        expect(failed.totals.residualJ.verdict).toBe('failed');
        expect(failed.totals.residualJ.valueJ).toBeCloseTo(500, 9);
        expect(thermalEnergyBudgetStatusLabel(failed)).toBe('Outside tolerance');
    });

    it('normalizes hour endpoints to a positive physical interval in seconds', () => {
        const budget = thermalEnergyBudgetFromRequest({
            scope: { kind: 'region', region: 'a', regions: ['a'] },
            interval: { from: { id: '0', value: 0, unit: 'h' }, to: { id: '0.0025', value: 0.0025, unit: 'h' } },
            cadence: { maxStepS: 10, basis: 'explicit maximum step' },
            terms: [
                boundary('boundary:a:wall', 'a', [
                    [0, 1],
                    [9, 1]
                ]),
                source('a')
            ],
            inventories: [
                {
                    region: 'a',
                    from: { write: { id: '0', value: 0, unit: 'h' }, energyJ: 0, method: 'volume integral', source: '0/a/T' },
                    to: { write: { id: '0.0025', value: 0.0025, unit: 'h' }, energyJ: 9, method: 'volume integral', source: '0.0025/a/T' }
                }
            ],
            tolerance: { absoluteJoules: 1e-9, relativeFraction: 0 }
        });
        expect(budget.interval.durationS).toBeCloseTo(9, 9);
        expect(budget.totals.boundaryJ.valueJ).toBeCloseTo(9, 9);
        expect(budget.totals.residualJ.verdict).toBe('passed');
    });
});

describe('compositeTrapezoidJ', () => {
    it('is exact for a linear rate on nonuniform sorted input', () => {
        expect(
            compositeTrapezoidJ([
                { timeS: 7, valueW: 3 },
                { timeS: 0, valueW: 10 },
                { timeS: 2, valueW: 8 }
            ])
        ).toBeCloseTo(45.5, 12);
    });
    it('rejects a duplicate timestamp and a non-finite value', () => {
        expect(
            compositeTrapezoidJ([
                { timeS: 0, valueW: 1 },
                { timeS: 0, valueW: 2 }
            ])
        ).toBeUndefined();
        expect(compositeTrapezoidJ([{ timeS: 0, valueW: Number.NaN }])).toBeUndefined();
    });
});

describe('series handoff helpers', () => {
    it('builds the same budget from a backend series and reports a missing cadence', () => {
        const series = {
            from: FROM,
            to: TO,
            terms: [
                boundary('boundary:a:wall', 'a', [
                    [0, 100],
                    [5, 50],
                    [10, 0]
                ]),
                source('a')
            ],
            inventories: [inventory('a', 0, 500)],
            cadence: { maxStepS: 5, basis: 'fixture schedule' }
        };
        const budget = thermalEnergyBudgetFromSeries(
            series,
            { kind: 'region', region: 'a', regions: ['a'] },
            thermalEnergyBudgetCadenceFromSeries(series),
            { absoluteJoules: 1e-9, relativeFraction: 0 }
        );
        expect(budget.coverage.state).toBe('complete');
        expect(budget.totals.residualJ.verdict).toBe('passed');
        const missing = thermalEnergyBudgetCadenceFromSeries({ ...series, cadence: { maxStepS: null, basis: '' } });
        expect(missing.maxStepS).toBeNaN();
        expect(missing.basis).toBe('');
        expect(
            thermalEnergyBudgetFromRequest({
                scope: { kind: 'region', region: 'a', regions: ['a'] },
                interval: { from: FROM, to: TO },
                cadence: missing,
                terms: series.terms,
                inventories: series.inventories
            }).gaps.map((gap) => gap.id)
        ).toEqual(expect.arrayContaining(['cadence', 'cadence-basis']));
    });
});
