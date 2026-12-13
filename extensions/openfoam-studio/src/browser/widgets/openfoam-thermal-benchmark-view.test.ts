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
    OPENFOAM_THERMAL_BENCHMARK,
    evaluateThermalBenchmark,
    thermalReferenceValues,
    thermalTemperatureAt
} from '../../common/openfoam-thermal-benchmark';
import { thermalBudgetFromMeasurements } from '../../common/openfoam-thermal-budget';
import {
    parseThermalBudgetScope,
    serializeThermalBudgetScope,
    thermalBudgetEvaluationLabel,
    thermalBudgetScopeOptions,
    thermalBudgetSummary,
    thermalBudgetTermTone,
    thermalBudgetTermValueLabel,
    thermalBudgetTermWindowLabel,
    thermalCheckTone,
    thermalReferenceRows,
    thermalRowPositionLabel,
    thermalRowToleranceLabel,
    thermalRowTone,
    thermalVerdictLabel,
    thermalVerdictTone
} from './openfoam-thermal-benchmark-view';

function evaluation() {
    const reference = thermalReferenceValues(OPENFOAM_THERMAL_BENCHMARK)!;
    let offset = 0;
    const profiles = OPENFOAM_THERMAL_BENCHMARK.case.geometry.layers.map((layer) => {
        const positions = Array.from({ length: layer.cells }, (_, index) => offset + ((index + 0.5) * layer.thickness) / layer.cells);
        offset += layer.thickness;
        return {
            region: layer.id,
            positions,
            values: positions.map((position) => thermalTemperatureAt(OPENFOAM_THERMAL_BENCHMARK, reference.fluxDensity, position)),
            unit: 'K' as const,
            positionUnit: 'm' as const,
            field: 'T' as const,
            sampling: 'cell-centre' as const,
            source: 'fixture'
        };
    });
    return evaluateThermalBenchmark(OPENFOAM_THERMAL_BENCHMARK, {
        write: { id: '800', value: 800, unit: 's' },
        geometry: {
            referenceArea: OPENFOAM_THERMAL_BENCHMARK.case.geometry.area,
            unit: 'm2',
            layers: OPENFOAM_THERMAL_BENCHMARK.case.geometry.layers.map((layer) => ({
                id: layer.id,
                thickness: layer.thickness,
                cells: layer.cells,
                conductivity: layer.conductivity
            }))
        },
        temperatures: {
            hot: { value: 400, unit: 'K' },
            cold: { value: 300, unit: 'K' }
        },
        profiles,
        interfaceTemperature: {
            value: reference.interfaceTemperature,
            unit: 'K',
            method: 'paired-patch-values',
            sides: OPENFOAM_THERMAL_BENCHMARK.case.patches.interfaces.map((entry) => ({
                region: entry.region,
                patch: entry.patch,
                value: reference.interfaceTemperature,
                unit: 'K' as const
            })),
            source: 'fixture'
        },
        heatFlux: { value: reference.fluxDensity, unit: 'W/m2', signConvention: 'hot-to-cold', method: 'fixture', source: 'fixture' },
        heatRate: { value: reference.heatRate, unit: 'W', method: 'fixture', source: 'fixture' },
        provenance: { kind: 'analytic-fixture' }
    });
}

function budget() {
    return thermalBudgetFromMeasurements({
        scope: { kind: 'whole-case', regions: ['layerA', 'layerB'] },
        evaluation: {
            mode: 'window',
            from: { id: '400', value: 400, unit: 's' },
            to: { id: '800', value: 800, unit: 's' }
        },
        boundaries: [
            { region: 'layerA', patch: 'hot', role: 'external', valueW: 1, unit: 'W', source: 'wallHeatFlux' },
            {
                region: 'layerA',
                patch: 'layerA_to_layerB',
                role: 'interface',
                valueW: -1,
                unit: 'W',
                source: 'wallHeatFlux',
                pairId: 'pair'
            },
            {
                region: 'layerB',
                patch: 'layerB_to_layerA',
                role: 'interface',
                valueW: 1,
                unit: 'W',
                source: 'wallHeatFlux',
                pairId: 'pair'
            },
            { region: 'layerB', patch: 'cold', role: 'external', valueW: -1, unit: 'W', source: 'wallHeatFlux' }
        ],
        sources: [{ region: 'layerA', state: 'zero', valueW: 0, unit: 'W' }],
        inventories: [
            {
                region: 'layerA',
                from: { write: { id: '400', value: 400, unit: 's' }, energyJ: 100, method: 'rho Cp T', source: '400/T' },
                to: { write: { id: '800', value: 800, unit: 's' }, energyJ: 100, method: 'rho Cp T', source: '800/T' }
            },
            {
                region: 'layerB',
                from: { write: { id: '400', value: 400, unit: 's' }, energyJ: 100, method: 'rho Cp T', source: '400/T' },
                to: { write: { id: '800', value: 800, unit: 's' }, energyJ: 100, method: 'rho Cp T', source: '800/T' }
            }
        ],
        tolerance: { absoluteWatts: 1e-6 }
    });
}

describe('thermal card presentation helpers', () => {
    it('labels the reference targets with their units', () => {
        const rows = thermalReferenceRows(evaluation());
        expect(rows.map((row) => row.label)).toEqual([
            'Driving difference',
            'Total resistance',
            'Heat flux density',
            'Interface temperature',
            'Heat rate'
        ]);
        expect(rows[2].value).toBe('2222.22');
        expect(rows[2].unit).toBe('W/m2');
    });

    it('keeps success, failure, and incomplete labels distinct', () => {
        const passed = evaluation();
        expect(thermalVerdictLabel(passed)).toBe('Passed');
        expect(thermalVerdictTone(passed)).toBe('ok');
        expect(thermalCheckTone('unavailable')).toBe('muted');
        expect(thermalRowTone(passed.rows[0])).toBe('ok');
        expect(thermalRowPositionLabel(passed.rows[0])).toContain(' m');
        expect(thermalRowToleranceLabel(passed.rows[0])).toContain('±');
    });

    it('formats budget scopes, terms, and the residual label', () => {
        const evaluated = budget();
        const term = evaluated.terms.find((entry) => entry.kind === 'storage')!;
        expect(thermalBudgetSummary(evaluated).label).toBe('Balanced');
        expect(thermalBudgetTermValueLabel(term)).toBe('0 W');
        expect(thermalBudgetTermWindowLabel(term)).toContain('window 400 → 800');
        expect(thermalBudgetTermTone(term)).toBe('muted');
        expect(thermalBudgetEvaluationLabel(evaluated)).toContain('Time-window balance');
        expect(thermalBudgetScopeOptions(['layerA', 'layerB'])).toEqual([
            { value: 'whole-case', label: 'Whole case' },
            { value: 'region:layerA', label: 'layerA' },
            { value: 'region:layerB', label: 'layerB' }
        ]);
        expect(parseThermalBudgetScope('region:layerA')).toEqual({ kind: 'region', region: 'layerA' });
        expect(serializeThermalBudgetScope({ kind: 'region', region: 'layerA' })).toBe('region:layerA');
    });
});
