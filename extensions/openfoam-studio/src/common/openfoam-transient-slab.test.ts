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
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { OpenFOAMExactWrite } from './openfoam-evidence';
import type { OpenFOAMThermalBudgetScope, OpenFOAMThermalInventoryMeasurement } from './openfoam-thermal-budget';
import type { OpenFOAMThermalEnergyCadence, OpenFOAMThermalPowerSeries } from './openfoam-thermal-integration';
import { thermalEnergyBudgetFromRequest } from './openfoam-thermal-integration';
import type { OpenFOAMTransientSlabMeasurement } from './openfoam-transient-slab';
import {
    OPENFOAM_TRANSIENT_SLAB,
    evaluateTransientSlab,
    transientSlabCellAverage,
    transientSlabDecayRate,
    transientSlabEndHeatRateW,
    transientSlabEndRateSamples,
    transientSlabExcessEnergyJ,
    transientSlabReferenceValues,
    transientSlabTemperature
} from './openfoam-transient-slab';

interface SyntheticFixture {
    scope: OpenFOAMThermalBudgetScope;
    interval: { from: OpenFOAMExactWrite; to: OpenFOAMExactWrite };
    cadence: OpenFOAMThermalEnergyCadence;
    terms: OpenFOAMThermalPowerSeries[];
    inventories: OpenFOAMThermalInventoryMeasurement[];
    tolerance: { absoluteJoules: number; relativeFraction: number };
    expected: {
        decayRate: number;
        exactEnergyChangeJ: number;
        trapezoidEndRateEnergyJ: number;
        residualJ: number;
    };
}

const fixture = (): SyntheticFixture =>
    JSON.parse(
        fs.readFileSync(path.join(__dirname, '../../tests/fixtures/thermal-conduction/transient-slab-synthetic.json'), 'utf8')
    ) as SyntheticFixture;

interface CommittedSlabEvidence {
    reference: {
        decayRate: number;
        exactEnergyChangeJ: number;
        trapezoidEndRateEnergyJ: number;
    };
    observed: {
        energyDeltaJ: number;
        boundaryEnergyJ: number;
        residualJ: number;
        maxProfileAbsoluteErrorK: number;
    };
    measurement: {
        transientSlab: OpenFOAMTransientSlabMeasurement;
        thermalSeries: {
            from: OpenFOAMExactWrite;
            to: OpenFOAMExactWrite;
            terms: OpenFOAMThermalPowerSeries[];
            inventories: OpenFOAMThermalInventoryMeasurement[];
            cadence: OpenFOAMThermalEnergyCadence;
        };
    };
}

const committedSlab = (): CommittedSlabEvidence =>
    JSON.parse(
        fs.readFileSync(path.join(__dirname, '../../tests/fixtures/thermal-conduction/transient-slab-v2606.json'), 'utf8')
    ) as CommittedSlabEvidence;

function analyticMeasurement(): OpenFOAMTransientSlabMeasurement {
    const cells = 20;
    const length = OPENFOAM_TRANSIENT_SLAB.geometry.length;
    const positions = Array.from({ length: cells }, (_, index) => ((index + 0.5) * length) / cells);
    const profiles = OPENFOAM_TRANSIENT_SLAB.evaluation.timesS.map((timeS) => ({
        timeS,
        positions,
        temperaturesK: positions.map((_, index) =>
            transientSlabCellAverage((index * length) / cells, ((index + 1) * length) / cells, timeS)
        ),
        source: 'analytic fixture cell averages'
    }));
    const endSamples = transientSlabEndRateSamples(
        OPENFOAM_TRANSIENT_SLAB.evaluation.window.fromS,
        OPENFOAM_TRANSIENT_SLAB.evaluation.window.toS,
        OPENFOAM_TRANSIENT_SLAB.evaluation.cadenceS
    );
    return {
        interval: { fromS: OPENFOAM_TRANSIENT_SLAB.evaluation.window.fromS, toS: OPENFOAM_TRANSIENT_SLAB.evaluation.window.toS },
        profiles,
        endRates: [
            { end: 'x0', samples: endSamples, source: 'analytic end rate at x = 0' },
            { end: 'xL', samples: endSamples, source: 'analytic end rate at x = L' }
        ],
        energies: OPENFOAM_TRANSIENT_SLAB.evaluation.timesS.map((timeS) => ({
            timeS,
            excessEnergyJ: transientSlabExcessEnergyJ(timeS),
            method: 'volume integral of rho Cp (T - T0)',
            source: 'analytic inventory'
        })),
        provenance: { kind: 'analytic-fixture', method: 'closed-form first-mode solution' }
    };
}

function analyticBudget(measurement: OpenFOAMTransientSlabMeasurement) {
    const from = { id: '10', value: 10, unit: 's' as const };
    const to = { id: '40', value: 40, unit: 's' as const };
    return thermalEnergyBudgetFromRequest({
        scope: { kind: 'region', region: 'slab', regions: ['slab'] },
        interval: { from, to },
        cadence: { maxStepS: 0.5, basis: 'analytic end rates every 0.5 s' },
        terms: [
            {
                id: 'end:x0',
                kind: 'external-boundary',
                region: 'slab',
                patch: 'x0',
                unit: 'W',
                source: 'analytic end rate at x = 0',
                samples: measurement.endRates?.[0].samples ?? []
            },
            {
                id: 'end:xL',
                kind: 'external-boundary',
                region: 'slab',
                patch: 'xL',
                unit: 'W',
                source: 'analytic end rate at x = L',
                samples: measurement.endRates?.[1].samples ?? []
            },
            {
                id: 'source:slab',
                kind: 'volumetric-source',
                region: 'slab',
                unit: 'W',
                source: 'fvOptions inspection',
                zeroBasis: 'No fvOptions source or qDot field is configured.',
                samples: []
            }
        ],
        inventories: [
            {
                region: 'slab',
                from: {
                    write: from,
                    energyJ: transientSlabExcessEnergyJ(10),
                    method: 'volume integral of rho Cp (T - T0)',
                    source: '10/slab/T'
                },
                to: {
                    write: to,
                    energyJ: transientSlabExcessEnergyJ(40),
                    method: 'volume integral of rho Cp (T - T0)',
                    source: '40/slab/T'
                }
            }
        ],
        tolerance: { absoluteJoules: 1, relativeFraction: 0 },
        source: 'analytic transient slab'
    });
}

describe('transientSlabReferenceValues', () => {
    it('matches the frozen decay rate, energy change, and quadrature targets', () => {
        const values = transientSlabReferenceValues();
        expect(values.diffusivity).toBeCloseTo(2e-6, 15);
        expect(values.decayRate).toBeCloseTo(0.04934802, 8);
        expect(values.initialExcessEnergyJ).toBeCloseTo(5092.958179, 5);
        expect(values.exactEnergyChangeJ).toBeCloseTo(-2401.77232, 5);
        expect(values.trapezoidEndRateEnergyJ).toBeCloseTo(-2401.89417, 5);
        expect(values.startEndRateW).toBeCloseTo(-76.7174444, 6);
        expect(values.endEndRateW).toBeCloseTo(-17.4560878, 6);
        expect(OPENFOAM_TRANSIENT_SLAB.evaluation.window).toEqual({ fromS: 10, toS: 40, unit: 's' });
        expect(transientSlabDecayRate()).toBe(values.decayRate);
    });

    it('holds the ends at T0 and integrates the full-slab mean excess', () => {
        expect(transientSlabTemperature(0, 17)).toBe(300);
        expect(transientSlabTemperature(OPENFOAM_TRANSIENT_SLAB.geometry.length, 17)).toBeCloseTo(300, 12);
        const length = OPENFOAM_TRANSIENT_SLAB.geometry.length;
        expect(transientSlabCellAverage(0, length, 12)).toBeCloseTo(
            300 + (2 * OPENFOAM_TRANSIENT_SLAB.initial.amplitude * Math.exp(-transientSlabDecayRate() * 12)) / Math.PI,
            12
        );
        expect(transientSlabEndHeatRateW(0)).toBeLessThan(0);
    });
});

describe('synthetic transient integration fixture', () => {
    it('integrates signed nonuniform histories and matches the frozen analytic difference', () => {
        const source = fixture();
        const budget = thermalEnergyBudgetFromRequest({
            scope: source.scope,
            interval: source.interval,
            cadence: source.cadence,
            terms: source.terms,
            inventories: source.inventories,
            tolerance: source.tolerance,
            source: 'synthetic transient slab fixture'
        });
        expect(budget.coverage.state).toBe('complete');
        expect(budget.coverage.sampleCount).toBe(124);
        expect(budget.coverage.largestSpacingS).toBe(0.5);
        expect(budget.totals.boundaryJ.valueJ).toBeCloseTo(source.expected.trapezoidEndRateEnergyJ, 7);
        expect(budget.totals.storageJ.deltaUJ).toBeCloseTo(source.expected.exactEnergyChangeJ, 7);
        expect(budget.totals.residualJ.verdict).toBe('passed');
        expect(budget.totals.residualJ.valueJ).toBeCloseTo(source.expected.residualJ, 7);
        expect(Math.abs(source.expected.residualJ)).toBeLessThan(1);
        const term = budget.terms.find((entry) => entry.id === 'end:x0');
        expect(term?.sampleCount).toBe(62);
        expect(term?.method).toBe('composite-trapezoidal');
        expect(budget.terms.find((entry) => entry.id === 'source:slab')?.method).toBe('declared-zero');
        expect(budget.gaps).toEqual([]);
    });

    it('passes the independent slab evaluator with a complete analytic budget', () => {
        const measurement = analyticMeasurement();
        const budget = analyticBudget(measurement);
        expect(budget.coverage.state).toBe('complete');
        const evaluation = evaluateTransientSlab(measurement, budget);
        expect(evaluation.verdict).toBe('passed');
        expect(evaluation.rows.length).toBeGreaterThan(60);
        expect(evaluation.checks.map((entry) => entry.id)).toEqual(
            expect.arrayContaining(['definition', 'interval', 'profile', 'end-rates', 'storage', 'integrated-budget'])
        );
        expect(evaluation.reference.values?.exactEnergyChangeJ).toBeCloseTo(-2401.77232, 5);
    });

    it('separates an analytic-reference failure from incomplete evidence', () => {
        const measurement = analyticMeasurement();
        const budget = analyticBudget(measurement);
        const perturbed: OpenFOAMTransientSlabMeasurement = {
            ...measurement,
            profiles: (measurement.profiles ?? []).map((profile) => ({
                ...profile,
                temperaturesK: profile.temperaturesK.map((value) => value + 1)
            }))
        };
        const failed = evaluateTransientSlab(perturbed, budget);
        expect(failed.verdict).toBe('failed');
        expect(failed.checks.find((entry) => entry.id === 'profile')?.state).toBe('passed');
        expect(failed.rows.some((row) => row.quantity === 'profileTemperature' && row.verdict === 'failed')).toBe(true);

        const incomplete: OpenFOAMTransientSlabMeasurement = { ...measurement, endRates: undefined };
        const unavailable = evaluateTransientSlab(incomplete, budget);
        expect(unavailable.verdict).toBe('unavailable');
        expect(unavailable.checks.find((entry) => entry.id === 'end-rates')?.state).toBe('unavailable');
    });

    it('fails the evaluator when a complete integrated budget has a residual failure', () => {
        const measurement = analyticMeasurement();
        const budget = analyticBudget(measurement);
        const wrongInventory = {
            ...budget,
            interval: budget.interval,
            coverage: budget.coverage,
            totals: {
                ...budget.totals,
                storageJ: { ...budget.totals.storageJ, deltaUJ: 1000, releaseJ: -1000 },
                residualJ: {
                    ...budget.totals.residualJ,
                    state: 'available' as const,
                    verdict: 'failed' as const,
                    valueJ: -3401.894,
                    toleranceJ: 1,
                    detail: 'Synthetic residual failure.'
                }
            }
        };
        const evaluation = evaluateTransientSlab(measurement, wrongInventory);
        expect(evaluation.verdict).toBe('failed');
        expect(evaluation.checks.find((entry) => entry.id === 'integrated-budget')?.state).toBe('failed');
    });

    it('rejects an interval that is not the frozen one', () => {
        const measurement = analyticMeasurement();
        const shifted: OpenFOAMTransientSlabMeasurement = { ...measurement, interval: { fromS: 9, toS: 40 } };
        const evaluation = evaluateTransientSlab(shifted, analyticBudget(measurement));
        expect(evaluation.verdict).toBe('unavailable');
        expect(evaluation.checks.find((entry) => entry.id === 'interval')?.state).toBe('unavailable');
    });
});

describe('committed OpenFOAM v2606 transient slab evidence', () => {
    it('passes the integrated evaluator and the independent reference', () => {
        const evidence = committedSlab();
        const series = evidence.measurement.thermalSeries;
        const budget = thermalEnergyBudgetFromRequest({
            scope: { kind: 'region', region: 'slab', regions: ['slab'] },
            interval: { from: series.from, to: series.to },
            cadence: series.cadence,
            terms: series.terms,
            inventories: series.inventories,
            tolerance: { absoluteJoules: 5, relativeFraction: 0.005 },
            source: 'committed OpenFOAM v2606 transient slab evidence'
        });
        expect(budget.coverage.state).toBe('complete');
        expect(budget.coverage.largestSpacingS).toBe(0.5);
        expect(budget.totals.storageJ.deltaUJ).toBeCloseTo(evidence.observed.energyDeltaJ, 6);
        expect(budget.totals.boundaryJ.valueJ).toBeCloseTo(evidence.observed.boundaryEnergyJ, 6);
        expect(budget.totals.residualJ.verdict).toBe('passed');
        expect(budget.totals.residualJ.valueJ).toBeCloseTo(evidence.observed.residualJ, 6);
        expect(evaluateTransientSlab(evidence.measurement.transientSlab, budget).verdict).toBe('passed');
        expect(evidence.reference.decayRate).toBeCloseTo(0.04934802, 8);
        expect(evidence.reference.exactEnergyChangeJ).toBeCloseTo(-2401.77232, 5);
        expect(evidence.observed.maxProfileAbsoluteErrorK).toBeLessThan(
            OPENFOAM_TRANSIENT_SLAB.evaluation.tolerance.profileTemperature.absolute
        );
    });
});
