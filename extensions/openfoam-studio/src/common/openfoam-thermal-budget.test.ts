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
import type {
    OpenFOAMThermalBoundaryMeasurement,
    OpenFOAMThermalBudgetRequest,
    OpenFOAMThermalInventoryMeasurement,
    OpenFOAMThermalSourceMeasurement
} from './openfoam-thermal-budget';
import {
    thermalBudgetEvidenceJson,
    thermalBudgetFromMeasurements,
    thermalBudgetReportEvidence,
    thermalBudgetResidualLabel
} from './openfoam-thermal-budget';

const FROM = { id: '400', value: 400, unit: 's' as const };
const TO = { id: '800', value: 800, unit: 's' as const };

function boundary(
    region: string,
    patch: string,
    role: 'external' | 'interface' | 'insulated',
    valueW: number,
    pairId?: string
): OpenFOAMThermalBoundaryMeasurement {
    return {
        region,
        patch,
        role,
        valueW,
        unit: 'W',
        write: TO,
        source: `wallHeatFlux ${region}/${patch}`,
        ...(pairId === undefined ? {} : { pairId })
    };
}

function boundaries(): OpenFOAMThermalBoundaryMeasurement[] {
    return [
        boundary('layerA', 'hot', 'external', 22.222222224678),
        boundary('layerA', 'layerA_to_layerB', 'interface', -22.222222224285, 'layerA-layerB'),
        boundary('layerA', 'sides', 'insulated', 0),
        boundary('layerB', 'cold', 'external', -22.222222220144),
        boundary('layerB', 'layerB_to_layerA', 'interface', 22.222222224285, 'layerA-layerB'),
        boundary('layerB', 'sides', 'insulated', 0)
    ];
}

function sources(): OpenFOAMThermalSourceMeasurement[] {
    return ['layerA', 'layerB'].map((region) => ({
        region,
        state: 'zero',
        valueW: 0,
        unit: 'W',
        detail: 'No fvOptions source is configured for this region.',
        write: TO
    }));
}

function inventories(
    layerAFrom = 3944.444456878634,
    layerATo = 3944.444456878634,
    layerBFrom = 6888.888947698815,
    layerBTo = 6888.888947698815
): OpenFOAMThermalInventoryMeasurement[] {
    return [
        {
            region: 'layerA',
            from: { write: FROM, energyJ: layerAFrom, method: 'volume integral of rho Cp T', source: '400/layerA/T' },
            to: { write: TO, energyJ: layerATo, method: 'volume integral of rho Cp T', source: '800/layerA/T' }
        },
        {
            region: 'layerB',
            from: { write: FROM, energyJ: layerBFrom, method: 'volume integral of rho Cp T', source: '400/layerB/T' },
            to: { write: TO, energyJ: layerBTo, method: 'volume integral of rho Cp T', source: '800/layerB/T' }
        }
    ];
}

function request(overrides: Partial<OpenFOAMThermalBudgetRequest> = {}): OpenFOAMThermalBudgetRequest {
    return {
        scope: { kind: 'whole-case', regions: ['layerA', 'layerB'] },
        evaluation: { mode: 'window', from: FROM, to: TO },
        boundaries: boundaries(),
        sources: sources(),
        inventories: inventories(),
        tolerance: { absoluteWatts: 1e-6, relativeFraction: 0.005 },
        source: 'qualification fixture',
        ...overrides
    };
}

const committed = (): {
    boundaries: OpenFOAMThermalBoundaryMeasurement[];
    sources: OpenFOAMThermalSourceMeasurement[];
    inventories: OpenFOAMThermalInventoryMeasurement[];
} =>
    JSON.parse(fs.readFileSync(path.join(__dirname, '../../tests/fixtures/thermal-conduction/two-layer-steady.json'), 'utf8')) as {
        boundaries: OpenFOAMThermalBoundaryMeasurement[];
        sources: OpenFOAMThermalSourceMeasurement[];
        inventories: OpenFOAMThermalInventoryMeasurement[];
    };

describe('thermalBudgetFromMeasurements', () => {
    it('closes the committed OpenFOAM v2606 whole-case budget', () => {
        const source = committed();
        const budget = thermalBudgetFromMeasurements({
            scope: { kind: 'whole-case', regions: ['layerA', 'layerB'] },
            evaluation: { mode: 'window', from: FROM, to: TO },
            boundaries: source.boundaries,
            sources: source.sources,
            inventories: source.inventories,
            tolerance: { absoluteWatts: 1e-6, relativeFraction: 0.005 },
            source: 'committed thermal fixture'
        });
        expect(budget.totals.residualW.state).toBe('available');
        expect(budget.totals.residualW.verdict).toBe('passed');
        expect(Math.abs(budget.totals.residualW.valueW ?? Number.NaN)).toBeLessThan(1e-6);
        expect(budget.totals.storageW?.valueW).toBeCloseTo(0, 9);
        expect(budget.gaps).toEqual([]);
    });
    it('counts a paired interface once and closes the whole-case window balance', () => {
        const budget = thermalBudgetFromMeasurements(request());
        expect(budget.totals.residualW.state).toBe('available');
        expect(budget.totals.residualW.verdict).toBe('passed');
        expect(budget.totals.residualW.valueW).toBeCloseTo(0, 6);
        expect(budget.totals.contributionsW.countedTermIds).toContain('interface-pair:layerA-layerB');
        expect(budget.totals.contributionsW.countedTermIds).not.toContain('boundary:layerA:layerA_to_layerB:1');
        expect(budget.terms.find((term) => term.id === 'interface-pair:layerA-layerB')?.counted).toBe(true);
        expect(budget.totals.storageW?.valueW).toBeCloseTo(0, 9);
        expect(budget.totals.inventoryJ?.state).toBe('available');
        expect(budget.totals.inventoryJ?.deltaJ).toBeCloseTo(0, 9);
        expect(thermalBudgetResidualLabel(budget)).toBe('Balanced');
    });

    it('counts the own interface side for a region scope', () => {
        const budget = thermalBudgetFromMeasurements(
            request({ scope: { kind: 'region', region: 'layerA', regions: ['layerA', 'layerB'] } })
        );
        expect(budget.totals.residualW.verdict).toBe('passed');
        expect(budget.terms.find((term) => term.id === 'boundary:layerA:layerA_to_layerB:1')?.counted).toBe(true);
        expect(budget.terms.find((term) => term.id === 'interface-pair:layerA-layerB')).toBeUndefined();
        expect(budget.totals.contributionsW.countedTermIds.some((id) => id.startsWith('boundary:layerB'))).toBe(false);
    });

    it('labels an instantaneous read separately and excludes storage', () => {
        const budget = thermalBudgetFromMeasurements(
            request({
                evaluation: { mode: 'instant', write: TO },
                inventories: undefined
            })
        );
        expect(budget.evaluation.mode).toBe('instant');
        expect(budget.evaluation.label).toContain('storage excluded');
        expect(budget.terms.some((term) => term.kind === 'storage')).toBe(false);
        expect(budget.gaps.some((gap) => gap.id === 'storage')).toBe(false);
        expect(budget.totals.residualW.verdict).toBe('passed');
    });

    it('computes a nonzero storage release from two compatible inventories', () => {
        const budget = thermalBudgetFromMeasurements(
            request({
                scope: { kind: 'region', region: 'layerA', regions: ['layerA'] },
                boundaries: [boundary('layerA', 'hot', 'external', 2)],
                sources: [
                    {
                        region: 'layerA',
                        state: 'zero',
                        valueW: 0,
                        unit: 'W',
                        detail: 'No source is configured.',
                        write: TO
                    }
                ],
                inventories: inventories(1000, 1800, 0, 0).slice(0, 1)
            })
        );
        expect(budget.totals.storageW?.valueW).toBeCloseTo(-2, 7);
        expect(budget.totals.residualW.valueW).toBeCloseTo(0, 7);
        expect(budget.totals.residualW.verdict).toBe('passed');
        expect(budget.totals.inventoryJ?.deltaJ).toBeCloseTo(800, 7);
        expect(budget.terms.find((term) => term.kind === 'storage')?.signConvention).toContain('stored energy decreases');
        expect(budget.totals.residualW.toleranceW).toBeGreaterThan(0);
    });

    it('keeps missing storage, source, and pair coverage explicitly unavailable', () => {
        const noStorage = thermalBudgetFromMeasurements(request({ inventories: undefined }));
        expect(noStorage.gaps.map((gap) => gap.id)).toContain('storage');
        expect(noStorage.totals.residualW.state).toBe('unavailable');
        expect(noStorage.totals.contributionsW.state).toBe('unavailable');
        expect(noStorage.totals.contributionsW.partialValueW).toBeCloseTo(0, 6);

        const noSource = thermalBudgetFromMeasurements(request({ sources: [] }));
        expect(noSource.gaps.map((gap) => gap.id)).toContain('volumetric-source');
        expect(noSource.totals.residualW.state).toBe('unavailable');

        const oneSide = thermalBudgetFromMeasurements(
            request({ boundaries: boundaries().filter((entry) => entry.region !== 'layerB' || entry.role !== 'interface') })
        );
        expect(oneSide.gaps.map((gap) => gap.id)).toContain('interface-pair:layerA-layerB');
        expect(oneSide.totals.residualW.state).toBe('unavailable');
    });

    it('rejects an ambiguous inventory alias and an incompatible source unit', () => {
        const alias = thermalBudgetFromMeasurements(request({ evaluation: { mode: 'window', from: TO, to: TO } }));
        expect(alias.gaps.map((gap) => gap.id)).toContain('storage-alias');
        expect(alias.totals.residualW.state).toBe('unavailable');

        const unit = thermalBudgetFromMeasurements(
            request({
                sources: [
                    {
                        region: 'layerA',
                        state: 'available',
                        valueW: 1,
                        unit: 'J' as 'W',
                        method: 'wrong unit',
                        source: 'bad source'
                    }
                ]
            })
        );
        expect(unit.gaps.map((gap) => gap.id)).toContain('source-unit:0');
        expect(unit.totals.residualW.state).toBe('unavailable');
    });

    it('keeps a measured physical zero distinct from missing coverage', () => {
        const budget = thermalBudgetFromMeasurements(request());
        const insulated = budget.terms.find((term) => term.patch === 'sides' && term.region === 'layerA');
        expect(insulated?.state).toBe('zero');
        expect(budget.totals.contributionsW.zeroTermIds).toContain(insulated?.id);
        expect(budget.totals.contributionsW.missingTermIds).not.toContain(insulated?.id);
        const missing = boundaries().map((entry) =>
            entry.patch === 'sides' && entry.region === 'layerA' ? { ...entry, valueW: undefined } : entry
        );
        expect(thermalBudgetFromMeasurements(request({ boundaries: missing })).totals.residualW.state).toBe('unavailable');
    });

    it('rejects relabeling measurements from a different exact write', () => {
        const budget = thermalBudgetFromMeasurements(request({ measuredWrite: TO, evaluation: { mode: 'instant', write: FROM } }));
        expect(budget.terms).toEqual([]);
        expect(budget.gaps.map(({ id }) => id)).toContain('measurement-write');
        expect(budget.totals.residualW.state).toBe('unavailable');
    });
    it('produces deterministic evidence and a report section', () => {
        const budget = thermalBudgetFromMeasurements(request());
        expect(thermalBudgetEvidenceJson(budget)).toBe(thermalBudgetEvidenceJson(budget));
        const report = thermalBudgetReportEvidence(budget);
        expect(report.scope.kind).toBe('whole-case');
        expect(report.evaluation.mode).toBe('window');
        expect(report.totals.residualW.verdict).toBe('passed');
        expect(report.terms.some((term) => term.id === 'interface-pair:layerA-layerB')).toBe(true);
        expect(report.gaps).toEqual([]);
    });
});
