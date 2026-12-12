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

/**
 * Editable custom-case preset for the bundled laminar channel benchmark.
 *
 * Apply it through the custom case editor's ordinary draft update; it never
 * saves the project, starts a build, or starts a solver. This is the reviewed
 * benchmark case, not a general channel default: the geometry, viscosity,
 * inlet, and steady run window are chosen to match the analytic reference in
 * `openfoam-benchmark.ts`.
 *
 * @module openfoam-studio/common
 */

import type { CustomPatch, Vector3 } from './openfoam-custom-state';

/** Typed draft changes that configure the benchmark channel. */
export interface OpenFOAMBenchmarkChannelPreset {
    solver: 'icoFoam';
    mesh: { kind: 'block'; size: Vector3; cells: Vector3 };
    patches: CustomPatch[];
    viscosity: number;
    initialVelocity: Vector3;
    initialPressure: number;
    inletVelocity: Vector3;
    outletPressure: number;
    endTime: number;
    deltaT: number;
    writeInterval: number;
    processes: number;
    /** Clear heated-case inputs that do not belong to the laminar benchmark. */
    thermal: undefined;
    /** Clear a mapped heat source that does not belong to the laminar benchmark. */
    heating: undefined;
    /** Clear a conjugate solid layer that does not belong to the laminar benchmark. */
    solidLayer: undefined;
}

const BENCHMARK_CHANNEL: OpenFOAMBenchmarkChannelPreset = {
    solver: 'icoFoam',
    mesh: { kind: 'block', size: [0.1, 0.002, 0.02], cells: [20, 20, 4] },
    patches: [
        { name: 'inlet', role: 'inlet' },
        { name: 'outlet', role: 'outlet' },
        { name: 'wall', role: 'wall' }
    ],
    viscosity: 1e-6,
    initialVelocity: [0, 0, 0],
    initialPressure: 0,
    inletVelocity: [0.001, 0, 0],
    outletPressure: 0,
    endTime: 24,
    deltaT: 0.005,
    writeInterval: 12,
    processes: 1,
    thermal: undefined,
    heating: undefined,
    solidLayer: undefined
};

/**
 * Return independent draft changes for the benchmark channel.
 *
 * The caller merges the result into the current draft. Every nested value is
 * copied so later edits cannot mutate the committed preset.
 */
export function benchmarkChannelPreset(): OpenFOAMBenchmarkChannelPreset {
    return {
        ...BENCHMARK_CHANNEL,
        mesh: {
            ...BENCHMARK_CHANNEL.mesh,
            size: [...BENCHMARK_CHANNEL.mesh.size],
            cells: [...BENCHMARK_CHANNEL.mesh.cells]
        },
        patches: BENCHMARK_CHANNEL.patches.map((patch) => ({ ...patch })),
        initialVelocity: [...BENCHMARK_CHANNEL.initialVelocity],
        inletVelocity: [...BENCHMARK_CHANNEL.inletVelocity]
    };
}
