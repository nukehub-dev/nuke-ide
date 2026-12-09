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
import type { OpenFOAMThermalBenchmarkDefinition, OpenFOAMThermalBenchmarkMeasurement } from './openfoam-thermal-benchmark';
import {
    OPENFOAM_THERMAL_BENCHMARK,
    OPENFOAM_THERMAL_NEAR_ZERO_BENCHMARK,
    createTwoLayerThermalBenchmarkDefinition,
    evaluateThermalBenchmark,
    thermalBenchmarkEvidenceJson,
    thermalBenchmarkReportEvidence,
    thermalReferenceValues,
    thermalTemperatureAt
} from './openfoam-thermal-benchmark';

function measurement(
    definition: OpenFOAMThermalBenchmarkDefinition = OPENFOAM_THERMAL_BENCHMARK,
    overrides: Partial<OpenFOAMThermalBenchmarkMeasurement> = {}
): OpenFOAMThermalBenchmarkMeasurement {
    const reference = thermalReferenceValues(definition);
    if (reference === undefined) {
        throw new Error('The test definition must be valid.');
    }
    let offset = 0;
    const profiles = definition.case.geometry.layers.map((layer) => {
        const positions = Array.from({ length: layer.cells }, (_, index) => offset + ((index + 0.5) * layer.thickness) / layer.cells);
        offset += layer.thickness;
        return {
            region: layer.id,
            positions,
            values: positions.map((position) => thermalTemperatureAt(definition, reference.fluxDensity, position)),
            unit: 'K' as const,
            positionUnit: 'm' as const,
            field: 'T' as const,
            sampling: 'cell-centre' as const,
            source: 'analytic fixture'
        };
    });
    return {
        write: { id: '800', value: 800, unit: 's' },
        geometry: {
            referenceArea: definition.case.geometry.area,
            unit: 'm2',
            layers: definition.case.geometry.layers.map((layer) => ({
                id: layer.id,
                thickness: layer.thickness,
                cells: layer.cells,
                conductivity: layer.conductivity
            }))
        },
        temperatures: {
            hot: { value: definition.case.temperatures.hot.value, unit: 'K' },
            cold: { value: definition.case.temperatures.cold.value, unit: 'K' }
        },
        profiles,
        interfaceTemperature: {
            value: reference.interfaceTemperature,
            unit: 'K',
            method: 'paired-patch-values',
            sides: definition.case.patches.interfaces.map((entry) => ({
                region: entry.region,
                patch: entry.patch,
                value: reference.interfaceTemperature,
                unit: 'K' as const
            })),
            source: 'analytic fixture paired patches'
        },
        heatFlux: {
            value: reference.fluxDensity,
            unit: 'W/m2',
            signConvention: 'hot-to-cold',
            method: 'analytic fixture',
            source: 'fixture'
        },
        heatRate: {
            value: reference.heatRate,
            unit: 'W',
            method: 'analytic fixture',
            source: 'fixture'
        },
        provenance: { kind: 'analytic-fixture', method: 'synthetic analytic values; not a solver run' },
        ...overrides
    };
}

const fixture = (): {
    measurement: OpenFOAMThermalBenchmarkMeasurement;
    observed: { maxCellCentreAbsoluteError: number; interfaceTemperature: number };
} =>
    JSON.parse(fs.readFileSync(path.join(__dirname, '../../tests/fixtures/thermal-conduction/two-layer-steady.json'), 'utf8')) as {
        measurement: OpenFOAMThermalBenchmarkMeasurement;
        observed: { maxCellCentreAbsoluteError: number; interfaceTemperature: number };
    };

describe('thermalReferenceValues', () => {
    it('computes the frozen two-layer series resistance targets', () => {
        const result = thermalReferenceValues(OPENFOAM_THERMAL_BENCHMARK);
        expect(result).toBeDefined();
        expect(result!.layerResistance.layerA).toBeCloseTo(0.005, 12);
        expect(result!.layerResistance.layerB).toBeCloseTo(0.04, 12);
        expect(result!.totalResistance).toBeCloseTo(0.045, 12);
        expect(result!.fluxDensity).toBeCloseTo(2222.222222222222, 9);
        expect(result!.interfaceTemperature).toBeCloseTo(388.8888888888889, 9);
        expect(result!.heatRate).toBeCloseTo(22.22222222222222, 9);
    });

    it('evaluates the analytic profile at both layer cell centres', () => {
        const reference = thermalReferenceValues(OPENFOAM_THERMAL_BENCHMARK)!;
        expect(thermalTemperatureAt(OPENFOAM_THERMAL_BENCHMARK, reference.fluxDensity, 0.00125)).toBeCloseTo(398.611111, 6);
        expect(thermalTemperatureAt(OPENFOAM_THERMAL_BENCHMARK, reference.fluxDensity, 0.01)).toBeCloseTo(388.888889, 6);
        expect(thermalTemperatureAt(OPENFOAM_THERMAL_BENCHMARK, reference.fluxDensity, 0.01125)).toBeCloseTo(383.333333, 6);
        expect(thermalTemperatureAt(OPENFOAM_THERMAL_BENCHMARK, reference.fluxDensity, 0.03)).toBeCloseTo(300, 6);
    });
});

describe('evaluateThermalBenchmark', () => {
    it('passes complete analytic evidence', () => {
        const evaluation = evaluateThermalBenchmark(OPENFOAM_THERMAL_BENCHMARK, measurement());
        expect(evaluation.verdict).toBe('passed');
        expect(evaluation.rows.length).toBe(4 + 8 + 3);
        expect(evaluation.rows.every((row) => row.verdict === 'passed')).toBe(true);
        expect(evaluation.checks.find((entry) => entry.id === 'profile:layerA')?.state).toBe('passed');
        expect(evaluation.checks.find((entry) => entry.id === 'interface')?.state).toBe('passed');
        expect(evaluation.write).toEqual({ id: '800', value: 800, unit: 's' });
    });

    it('reports a tolerance failure distinctly from incomplete evidence', () => {
        const failed = evaluateThermalBenchmark(
            OPENFOAM_THERMAL_BENCHMARK,
            measurement(OPENFOAM_THERMAL_BENCHMARK, {
                interfaceTemperature: {
                    value: 389.5,
                    unit: 'K',
                    method: 'paired-patch-values',
                    sides: OPENFOAM_THERMAL_BENCHMARK.case.patches.interfaces.map((entry) => ({
                        region: entry.region,
                        patch: entry.patch,
                        value: 389.5,
                        unit: 'K' as const
                    }))
                }
            })
        );
        expect(failed.verdict).toBe('failed');
        expect(failed.rows.find((row) => row.quantity === 'interfaceTemperature')?.verdict).toBe('failed');
        const incomplete = evaluateThermalBenchmark(OPENFOAM_THERMAL_BENCHMARK, measurement(OPENFOAM_THERMAL_BENCHMARK, { profiles: [] }));
        expect(incomplete.verdict).toBe('unavailable');
        expect(incomplete.checks.find((entry) => entry.id === 'profile')?.state).toBe('unavailable');
    });

    it('rejects a changed geometry, changed boundary temperature, or stale write', () => {
        const changed = measurement();
        changed.geometry.layers[0].thickness = 0.02;
        expect(evaluateThermalBenchmark(OPENFOAM_THERMAL_BENCHMARK, changed).verdict).toBe('unavailable');
        const stale = measurement(OPENFOAM_THERMAL_BENCHMARK, { write: { id: '0', value: 0, unit: 's' } });
        expect(evaluateThermalBenchmark(OPENFOAM_THERMAL_BENCHMARK, stale).verdict).toBe('unavailable');
        const cold = measurement();
        cold.temperatures.cold.value = 299;
        expect(evaluateThermalBenchmark(OPENFOAM_THERMAL_BENCHMARK, cold).verdict).toBe('unavailable');
    });

    it('treats a reversed heat-flux sign as a tolerance failure', () => {
        const source = measurement();
        source.heatFlux = { ...source.heatFlux!, value: -source.heatFlux!.value };
        const evaluation = evaluateThermalBenchmark(OPENFOAM_THERMAL_BENCHMARK, source);
        expect(evaluation.verdict).toBe('failed');
        expect(evaluation.rows.find((row) => row.quantity === 'heatFlux')?.verdict).toBe('failed');
    });

    it('treats disagreeing paired interface sides as unavailable', () => {
        const source = measurement();
        source.interfaceTemperature = {
            unit: 'K',
            method: 'paired-patch-values',
            sides: [
                { region: 'layerA', patch: 'layerA_to_layerB', value: 388.8889, unit: 'K' },
                { region: 'layerB', patch: 'layerB_to_layerA', value: 387.5, unit: 'K' }
            ]
        };
        const evaluation = evaluateThermalBenchmark(OPENFOAM_THERMAL_BENCHMARK, source);
        expect(evaluation.verdict).toBe('unavailable');
        expect(evaluation.checks.find((entry) => entry.id === 'interface')?.detail).toContain('differ');
    });

    it('passes the near-zero driving-difference companion without dividing by a tiny reference', () => {
        const evaluation = evaluateThermalBenchmark(
            OPENFOAM_THERMAL_NEAR_ZERO_BENCHMARK,
            measurement(OPENFOAM_THERMAL_NEAR_ZERO_BENCHMARK)
        );
        expect(evaluation.verdict).toBe('passed');
        expect(evaluation.reference.values!.fluxDensity).toBeCloseTo(2.2222222222222223e-5, 9);
        expect(evaluation.rows.find((row) => row.quantity === 'heatFlux')?.relativeError).toBeCloseTo(0, 12);
    });

    it('keeps the definition copy independent', () => {
        const copy = createTwoLayerThermalBenchmarkDefinition();
        copy.case.temperatures.hot.value = 999;
        expect(OPENFOAM_THERMAL_BENCHMARK.case.temperatures.hot.value).toBe(400);
    });

    it('passes the committed OpenFOAM v2606 fixture at its reviewed write', () => {
        const source = fixture();
        const evaluation = evaluateThermalBenchmark(OPENFOAM_THERMAL_BENCHMARK, source.measurement);
        expect(evaluation.verdict).toBe('passed');
        expect(evaluation.write).toEqual({ id: '800', value: 800, unit: 's' });
        expect(source.observed.maxCellCentreAbsoluteError).toBeLessThan(1e-4);
        expect(source.observed.interfaceTemperature).toBeCloseTo(388.8888854980469, 9);
        expect(evaluation.rows.find((row) => row.quantity === 'heatFlux')?.measured).toBeCloseTo(2222.2221562011187, 6);
        expect(evaluation.rows.find((row) => row.quantity === 'heatRate')?.measured).toBeCloseTo(22.222222224285, 9);
    });

    it('produces deterministic evidence and report rows', () => {
        const evaluation = evaluateThermalBenchmark(OPENFOAM_THERMAL_BENCHMARK, measurement());
        expect(thermalBenchmarkEvidenceJson(evaluation)).toBe(thermalBenchmarkEvidenceJson(evaluation));
        const report = thermalBenchmarkReportEvidence(evaluation);
        expect(report.definitionId).toBe(OPENFOAM_THERMAL_BENCHMARK.id);
        expect(report.verdict).toBe('passed');
        expect(report.rows.find((row) => row.quantity === 'heatFlux')?.tolerance.absolute).toBe(0.05);
        expect(report.referenceValues?.interfaceTemperature).toBeCloseTo(388.8888888888889, 9);
        expect(report.checks?.length).toBeGreaterThan(0);
    });
});
