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
import { OPENFOAM_CHANNEL_BENCHMARK } from './openfoam-benchmark';
import { benchmarkChannelPreset } from './openfoam-benchmark-preset';
import { customProjectFindings } from './openfoam-custom-state';
import type { OpenFOAMCustomCase } from './openfoam-custom-state';

function draft(changes: Partial<OpenFOAMCustomCase> = {}): OpenFOAMCustomCase {
    const now = '2026-12-08T00:00:00.000Z';
    return {
        kind: 'custom',
        metadata: { name: 'Benchmark channel', description: '', created: now, modified: now },
        artifacts: {},
        ...benchmarkChannelPreset(),
        ...changes
    };
}

describe('benchmarkChannelPreset', () => {
    it('matches the committed benchmark case and steady window', () => {
        const preset = benchmarkChannelPreset();
        const benchmark = OPENFOAM_CHANNEL_BENCHMARK;
        expect(preset.solver).toBe(benchmark.case.solver);
        expect(preset.mesh.kind).toBe(benchmark.case.mesh);
        expect(preset.mesh.size[0]).toBe(benchmark.case.geometry.length);
        expect(preset.mesh.size[1]).toBe(benchmark.case.geometry.height);
        expect(preset.mesh.size[2]).toBe(benchmark.case.geometry.width);
        expect(preset.mesh.cells).toEqual([...benchmark.case.cells]);
        expect(preset.viscosity).toBe(benchmark.case.viscosity.value);
        expect(preset.inletVelocity).toEqual([benchmark.case.inletVelocity.value, 0, 0]);
        expect(preset.outletPressure).toBe(benchmark.case.outletPressure.value);
        expect(preset.endTime).toBe(benchmark.evaluation.window.to);
        expect(preset.writeInterval).toBe(benchmark.evaluation.window.to - benchmark.evaluation.window.from);
        expect(preset.patches.map((patch) => [patch.name, patch.role])).toEqual([
            ['inlet', 'inlet'],
            ['outlet', 'outlet'],
            ['wall', 'wall']
        ]);
        expect(preset.processes).toBe(1);
    });

    it('uses a stable fixed time step with a small streamwise Courant number', () => {
        const preset = benchmarkChannelPreset();
        const dx = preset.mesh.size[0]! / preset.mesh.cells[0]!;
        const maxVelocity = 1.6e-3;
        expect(preset.deltaT).toBeGreaterThanOrEqual(0.005);
        expect(preset.deltaT).toBeLessThanOrEqual(0.01);
        expect((maxVelocity * preset.deltaT) / dx).toBeLessThan(0.01);
    });

    it('is a build-ready draft without needing any additional case input', () => {
        expect(customProjectFindings(draft(), true)).toEqual([]);
        expect(customProjectFindings(draft({ metadata: { ...draft().metadata, name: '' } }), true)).not.toEqual([]);
    });

    it('clears heated and conjugate inputs when applied over another draft', () => {
        const heated = draft({
            solver: 'buoyantPimpleFoam',
            thermal: { density: 1000, heatCapacity: 4200, conductivity: 0.6, initialTemperature: 300, inletTemperature: 300 },
            heating: {
                statepoint: 'statepoint.h5',
                tallyId: 1,
                score: 'heating',
                sourceRate: 1,
                dimensions: [1, 1, 1],
                lower: [0, 0, 0],
                upper: [0.1, 0.002, 0.02],
                watts: [1]
            },
            solidLayer: { thickness: 0.01, cells: 3, density: 8000, heatCapacity: 450, conductivity: 80 },
            viscosity: 0.001,
            endTime: 0.2
        });
        const applied: OpenFOAMCustomCase = { ...heated, ...benchmarkChannelPreset() };
        expect(applied.solver).toBe('icoFoam');
        expect(applied.thermal).toBeUndefined();
        expect(applied.heating).toBeUndefined();
        expect(applied.solidLayer).toBeUndefined();
        expect(applied.viscosity).toBe(1e-6);
        expect(applied.endTime).toBe(24);
        expect(customProjectFindings(applied, true)).toEqual([]);
    });

    it('returns independent editable values and never carries project state', () => {
        const first = benchmarkChannelPreset();
        const second = benchmarkChannelPreset();
        expect(second).toEqual(first);
        expect(second).not.toBe(first);
        first.mesh.size[0] = 1;
        first.patches[0].name = 'changed';
        expect(benchmarkChannelPreset().mesh.size[0]).toBe(0.1);
        expect(benchmarkChannelPreset().patches[0].name).toBe('inlet');
        const preset = benchmarkChannelPreset() as unknown as Record<string, unknown>;
        for (const key of ['metadata', 'artifacts', 'sampling', 'results', 'kind']) {
            expect(preset).not.toHaveProperty(key);
        }
    });
});
