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

/**
 * Authored preset for the committed two-layer conduction fixture.
 *
 * The preset fills the ordinary custom-case controls so an older client still
 * validates and saves it. The backend branch recognizes `thermalBenchmark`
 * and writes the dedicated two-solid case instead of the fluid–solid channel.
 *
 * @module openfoam-studio/common
 */

import type { OpenFOAMCustomCase } from './openfoam-custom-state';
import { OPENFOAM_THERMAL_BENCHMARK } from './openfoam-thermal-benchmark';

/** Build a fresh, independent thermal benchmark draft. */
export function thermalBenchmarkPreset(): Partial<OpenFOAMCustomCase> {
    const layers = OPENFOAM_THERMAL_BENCHMARK.case.geometry.layers;
    const solid = layers[layers.length - 1];
    return {
        solver: 'chtMultiRegionFoam',
        mesh: { kind: 'block', size: [0.1, 0.1, 0.03], cells: [1, 1, 12] },
        patches: [
            { name: 'inlet', role: 'inlet' },
            { name: 'outlet', role: 'outlet' },
            { name: 'wall', role: 'wall' }
        ],
        solidLayer: {
            thickness: solid.thickness,
            cells: solid.cells,
            density: 1000,
            heatCapacity: 100,
            conductivity: solid.conductivity,
            initialTemperature: OPENFOAM_THERMAL_BENCHMARK.case.temperatures.cold.value,
            exteriorTemperature: OPENFOAM_THERMAL_BENCHMARK.case.temperatures.cold.value
        },
        thermal: {
            density: 1000,
            heatCapacity: 100,
            conductivity: solid.conductivity,
            initialTemperature: OPENFOAM_THERMAL_BENCHMARK.case.temperatures.cold.value,
            inletTemperature: OPENFOAM_THERMAL_BENCHMARK.case.temperatures.cold.value,
            inletK: 1e-5,
            inletOmega: 1,
            powerDensity: 0
        },
        thermalBenchmark: {
            hotTemperature: OPENFOAM_THERMAL_BENCHMARK.case.temperatures.hot.value,
            coldTemperature: OPENFOAM_THERMAL_BENCHMARK.case.temperatures.cold.value
        },
        viscosity: 1e-6,
        initialVelocity: [0, 0, 0],
        inletVelocity: [0, 0, 0],
        initialPressure: 100000,
        outletPressure: 100000,
        processes: 1,
        endTime: OPENFOAM_THERMAL_BENCHMARK.evaluation.window.to,
        deltaT: 0.25,
        writeInterval: OPENFOAM_THERMAL_BENCHMARK.evaluation.window.from,
        heating: undefined
    };
}
