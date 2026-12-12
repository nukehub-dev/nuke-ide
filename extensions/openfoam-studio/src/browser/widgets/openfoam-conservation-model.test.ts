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
import type { OpenFOAMAssessment } from '../../common/openfoam-evidence';
import { deriveRunAssessments } from '../../common/openfoam-review';
import type { OpenFOAMInterfaceSample, SavedFfnRun } from '../../common/openfoam-studio-protocol';
import {
    OPENFOAM_CONSERVATION_ABSOLUTE_FLOOR_W,
    OPENFOAM_HEATED_ADDED_HEAT_KEY,
    OPENFOAM_HEATED_OUTWARD_KEY,
    OPENFOAM_HEATED_RELATIVE_RESIDUAL_KEY,
    OPENFOAM_HEATED_RESIDUAL_KEY,
    OPENFOAM_HEATED_STORAGE_KEY,
    conservationFromHeatedSeries,
    conservationFromInterfaceSeries,
    type OpenFOAMHeatedBalanceRow
} from './openfoam-conservation-model';

function interfaceSample(overrides: Partial<OpenFOAMInterfaceSample> = {}): OpenFOAMInterfaceSample {
    return {
        time: 0.1,
        fluidWatts: 28.5,
        solidWatts: -28.4,
        imbalanceWatts: 0.1,
        ...overrides
    };
}

function heatedRow(values: Record<string, number | undefined> = {}, time = 0.2): OpenFOAMHeatedBalanceRow {
    return {
        time,
        values: {
            [OPENFOAM_HEATED_ADDED_HEAT_KEY]: 100,
            [OPENFOAM_HEATED_OUTWARD_KEY]: 60,
            [OPENFOAM_HEATED_STORAGE_KEY]: 39.5,
            [OPENFOAM_HEATED_RESIDUAL_KEY]: 0.5,
            ...values
        }
    };
}

function savedRun(overrides: Partial<SavedFfnRun> = {}): SavedFfnRun {
    return {
        id: 'run-1',
        templateId: 'custom',
        solver: 'chtMultiRegionFoam',
        startedAt: '2026-12-08T10:00:00.000Z',
        status: 'succeeded',
        snapshotFile: '/workspace/project.runs/run-1/input.json',
        caseDirectory: '/workspace/project.runs/run-1/case',
        ...overrides
    };
}

function conservation(assessments: readonly OpenFOAMAssessment[]): OpenFOAMAssessment {
    return assessments.find((assessment) => assessment.id === 'conservation')!;
}

describe('conservationFromInterfaceSeries', () => {
    it('uses the latest common written sample and preserves the signed imbalance', () => {
        const conversion = conservationFromInterfaceSeries([
            interfaceSample({ time: 0.3, fluidWatts: 30, solidWatts: -30.2, imbalanceWatts: -0.2 }),
            interfaceSample({ time: 0.1, fluidWatts: 20, solidWatts: -19, imbalanceWatts: 1 }),
            interfaceSample({ time: 0.2, fluidWatts: 25, solidWatts: -25.05, imbalanceWatts: -0.05 })
        ]);
        expect(conversion.state).toBe('available');
        if (conversion.state !== 'available') {
            return;
        }
        expect(conversion.evidence.imbalance).toBe(-0.2);
        expect(conversion.evidence.reference).toBe(30.2);
        expect(conversion.evidence.tolerance).toBe(OPENFOAM_CONSERVATION_ABSOLUTE_FLOOR_W);
        expect(conversion.evidence.unit).toBe('W');
        expect(conversion.evidence.terms).toEqual(['fluid interface heat', 'solid interface heat']);
        expect(conversion.evidence.source).toBe('sampleInterface interface heat');
        expect(conversion.evidence.window).toEqual({ from: '0.3 s', to: '0.3 s' });
    });

    it('derives the tolerance from the entering power above the absolute floor', () => {
        const conversion = conservationFromInterfaceSeries(
            [
                interfaceSample({ time: 0.1, fluidWatts: 1000, solidWatts: -999, imbalanceWatts: 1 }),
                interfaceSample({ time: 0.2, fluidWatts: 1000, solidWatts: -1002, imbalanceWatts: -2 })
            ],
            { tolerance: { absoluteWatts: 0.5, relativeFraction: 0.005 } }
        );
        expect(conversion.state).toBe('available');
        if (conversion.state !== 'available') {
            return;
        }
        expect(conversion.evidence.reference).toBe(1002);
        expect(conversion.evidence.tolerance).toBeCloseTo(5.01, 10);
    });

    it('honors a fully configurable tolerance', () => {
        const conversion = conservationFromInterfaceSeries([interfaceSample(), interfaceSample({ time: 0.2 })], {
            tolerance: { absoluteWatts: 0, relativeFraction: 0 }
        });
        expect(conversion.state).toBe('available');
        if (conversion.state !== 'available') {
            return;
        }
        expect(conversion.evidence.tolerance).toBe(0);
    });

    it('returns a reason with no samples', () => {
        const conversion = conservationFromInterfaceSeries([]);
        expect(conversion).toMatchObject({ state: 'unavailable' });
        if (conversion.state === 'unavailable') {
            expect(conversion.reason).toContain('no common written');
        }
    });

    it('returns a reason with only one common sample', () => {
        const conversion = conservationFromInterfaceSeries([interfaceSample()]);
        expect(conversion).toMatchObject({ state: 'unavailable' });
        if (conversion.state === 'unavailable') {
            expect(conversion.reason).toContain('Only one common written');
        }
    });

    it('does not average around inconsistent or non-watt rows', () => {
        const inconsistent = conservationFromInterfaceSeries([
            interfaceSample(),
            interfaceSample({ time: 0.2, fluidWatts: 30, solidWatts: -20, imbalanceWatts: 999 })
        ]);
        expect(inconsistent.state).toBe('unavailable');

        const missingWatts = conservationFromInterfaceSeries([
            { time: 0.1, fluidWatts: 1, solidWatts: -1, imbalanceWatts: 0 },
            { time: 0.2, fluidWatts: 1, solidWatts: -1 } as OpenFOAMInterfaceSample
        ]);
        expect(missingWatts.state).toBe('unavailable');

        const incompatible = conservationFromInterfaceSeries([
            { time: 0.1, fluidKilowatts: 1, solidKilowatts: -1 },
            { time: 0.2, fluidKilowatts: 1, solidKilowatts: -1 }
        ] as unknown as OpenFOAMInterfaceSample[]);
        expect(incompatible).toMatchObject({ state: 'unavailable' });
        if (incompatible.state === 'unavailable') {
            expect(incompatible.reason).toContain('watts');
        }
    });

    it('feeds a conclusive assessment with criterion, source, unit, and window', () => {
        const conversion = conservationFromInterfaceSeries([interfaceSample(), interfaceSample({ time: 0.2 })]);
        expect(conversion.state).toBe('available');
        if (conversion.state !== 'available') {
            return;
        }
        const assessment = conservation(deriveRunAssessments(savedRun(), { conservation: conversion.evidence }));
        expect(assessment.state).toBe('passed');
        expect(assessment.criterion).toContain('≤');
        expect(assessment.source).toBe('sampleInterface interface heat');
        expect(assessment.unit).toBe('W');
        expect(assessment.window).toEqual({ from: '0.2 s', to: '0.2 s' });
    });

    it('feeds a failed assessment when the signed imbalance exceeds tolerance', () => {
        const conversion = conservationFromInterfaceSeries(
            [
                interfaceSample({ time: 0.1, fluidWatts: 100, solidWatts: -90, imbalanceWatts: 10 }),
                interfaceSample({ time: 0.2, fluidWatts: 100, solidWatts: -90, imbalanceWatts: 10 })
            ],
            { tolerance: { relativeFraction: 0.005 } }
        );
        expect(conversion.state).toBe('available');
        if (conversion.state !== 'available') {
            return;
        }
        const assessment = conservation(deriveRunAssessments(savedRun(), { conservation: conversion.evidence }));
        expect(assessment.state).toBe('failed');
        expect(assessment.detail).toContain('10 W');
    });
});

describe('conservationFromHeatedSeries', () => {
    it('uses the latest complete heated balance and its storage interval', () => {
        const conversion = conservationFromHeatedSeries([
            heatedRow({ [OPENFOAM_HEATED_RESIDUAL_KEY]: 2 }, 0.1),
            heatedRow({ [OPENFOAM_HEATED_ADDED_HEAT_KEY]: 200, [OPENFOAM_HEATED_RESIDUAL_KEY]: -0.4 }, 0.2)
        ]);
        expect(conversion.state).toBe('available');
        if (conversion.state !== 'available') {
            return;
        }
        expect(conversion.evidence.imbalance).toBe(-0.4);
        expect(conversion.evidence.reference).toBe(200);
        expect(conversion.evidence.tolerance).toBe(2);
        expect(conversion.evidence.terms).toEqual(['added heating power', 'net outward sensible heat', 'sensible heat storage rate']);
        expect(conversion.evidence.missingTerms).toBeUndefined();
        expect(conversion.evidence.source).toBe('sampleCase sensible heat balance');
        expect(conversion.evidence.window).toEqual({ from: '0.1 s', to: '0.2 s' });
    });

    it('includes wall heat in the reference and terms when measured', () => {
        const conversion = conservationFromHeatedSeries([heatedRow({}, 0.1), heatedRow({ 'Wall heat input (W)': 25 }, 0.2)]);
        expect(conversion.state).toBe('available');
        if (conversion.state !== 'available') {
            return;
        }
        expect(conversion.evidence.reference).toBe(125);
        expect(conversion.evidence.tolerance).toBeCloseTo(1.25, 10);
        expect(conversion.evidence.terms).toContain('wall heat input');
    });

    it('preserves missing terms instead of computing a pass', () => {
        const conversion = conservationFromHeatedSeries([
            heatedRow({}, 0.1),
            heatedRow(
                {
                    [OPENFOAM_HEATED_ADDED_HEAT_KEY]: undefined,
                    [OPENFOAM_HEATED_OUTWARD_KEY]: undefined,
                    [OPENFOAM_HEATED_STORAGE_KEY]: undefined
                },
                0.2
            )
        ]);
        expect(conversion.state).toBe('available');
        if (conversion.state !== 'available') {
            return;
        }
        expect(conversion.evidence.missingTerms).toEqual([
            'added heating power',
            'net outward sensible heat',
            'sensible heat storage rate'
        ]);
        expect(conversion.evidence.reference).toBeUndefined();
        const assessment = conservation(
            deriveRunAssessments(savedRun({ solver: 'buoyantPimpleFoam' }), { conservation: conversion.evidence })
        );
        expect(assessment.state).toBe('notEvaluated');
        expect(assessment.detail).toContain('Missing balance terms');
    });

    it('returns a reason when the latest heat row has no residual', () => {
        const conversion = conservationFromHeatedSeries([
            heatedRow({}, 0.1),
            heatedRow({ [OPENFOAM_HEATED_RESIDUAL_KEY]: undefined }, 0.2)
        ]);
        expect(conversion).toMatchObject({ state: 'unavailable' });
        if (conversion.state === 'unavailable') {
            expect(conversion.reason).toContain('no complete sensible heat balance residual');
        }
    });

    it('does not substitute an older balance for a later incomplete row', () => {
        const conversion = conservationFromHeatedSeries([
            heatedRow({}, 0.1),
            heatedRow({}, 0.2),
            heatedRow({ [OPENFOAM_HEATED_RESIDUAL_KEY]: undefined, [OPENFOAM_HEATED_OUTWARD_KEY]: 61 }, 0.3)
        ]);
        expect(conversion.state).toBe('unavailable');
    });

    it('keeps a wall-only budget not evaluated because added heat is missing', () => {
        const conversion = conservationFromHeatedSeries([
            heatedRow({}, 0.1),
            heatedRow({ [OPENFOAM_HEATED_ADDED_HEAT_KEY]: undefined, 'Wall heat input (W)': 25 }, 0.2)
        ]);
        expect(conversion.state).toBe('available');
        if (conversion.state !== 'available') {
            return;
        }
        expect(conversion.evidence.reference).toBe(25);
        expect(conversion.evidence.missingTerms).toContain('added heating power');
        const assessment = conservation(
            deriveRunAssessments(savedRun({ solver: 'buoyantPimpleFoam' }), { conservation: conversion.evidence })
        );
        expect(assessment.state).toBe('notEvaluated');
    });

    it('labels the storage window from the preceding heat row', () => {
        const conversion = conservationFromHeatedSeries([
            heatedRow({}, 0.05),
            { time: 0.1, values: { 'Pressure inlet minus outlet (m²/s²)': 2 } },
            heatedRow({}, 0.15),
            heatedRow({}, 0.2)
        ]);
        expect(conversion.state).toBe('available');
        if (conversion.state !== 'available') {
            return;
        }
        expect(conversion.evidence.window).toEqual({ from: '0.15 s', to: '0.2 s' });
    });

    it('does not use an older balance when the latest write has no heat row', () => {
        const conversion = conservationFromHeatedSeries([
            heatedRow({}, 0.1),
            heatedRow({}, 0.2),
            { time: 0.3, values: { 'Temperature outlet minus inlet (K)': 4 } }
        ]);
        expect(conversion).toMatchObject({ state: 'unavailable' });
        if (conversion.state === 'unavailable') {
            expect(conversion.reason).toContain('latest written time');
        }
    });

    it('rejects relative or non-watt residuals', () => {
        const conversion = conservationFromHeatedSeries([
            heatedRow({}, 0.1),
            heatedRow(
                {
                    [OPENFOAM_HEATED_RESIDUAL_KEY]: undefined,
                    [OPENFOAM_HEATED_RELATIVE_RESIDUAL_KEY]: 0.4
                },
                0.2
            )
        ]);
        expect(conversion).toMatchObject({ state: 'unavailable' });
        if (conversion.state === 'unavailable') {
            expect(conversion.reason).toContain('not a signed watt balance');
        }
    });

    it('returns a reason with no preceding written time', () => {
        const conversion = conservationFromHeatedSeries([heatedRow()]);
        expect(conversion).toMatchObject({ state: 'unavailable' });
        if (conversion.state === 'unavailable') {
            expect(conversion.reason).toContain('no preceding heat row');
        }
    });

    it('honors a configurable absolute floor for near-zero input', () => {
        const conversion = conservationFromHeatedSeries(
            [
                heatedRow({ [OPENFOAM_HEATED_ADDED_HEAT_KEY]: 0 }, 0.1),
                heatedRow({ [OPENFOAM_HEATED_ADDED_HEAT_KEY]: 0, [OPENFOAM_HEATED_RESIDUAL_KEY]: 0.75 }, 0.2)
            ],
            { tolerance: { absoluteWatts: 0.5, relativeFraction: 0.01 } }
        );
        expect(conversion.state).toBe('available');
        if (conversion.state !== 'available') {
            return;
        }
        expect(conversion.evidence.tolerance).toBe(0.5);
        const assessment = conservation(
            deriveRunAssessments(savedRun({ solver: 'buoyantPimpleFoam' }), { conservation: conversion.evidence })
        );
        expect(assessment.state).toBe('failed');
    });
});
