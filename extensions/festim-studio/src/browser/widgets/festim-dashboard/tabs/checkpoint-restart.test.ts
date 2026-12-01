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
import type { FestimState } from '../../../../common/festim-state-schema';
import { createDefaultFestimState } from '../../../../common/festim-state-schema';
import { FestimPythonExporter } from '../../../script-generator/python-exporter';
import {
    buildCheckpointRestartState,
    defaultCheckpointRestartCaseName,
    defaultCheckpointRestartFinalTime,
    defaultCheckpointRestartFunctionName,
    isCheckpointRestartArtifact,
    validateCheckpointRestartOptions
} from './checkpoint-restart';

function createRestartState(): FestimState {
    const state = createDefaultFestimState();
    state.metadata.name = 'Case';
    state.metadata.created = '2020-01-01T00:00:00.000Z';
    state.metadata.modified = '2020-01-01T00:00:00.000Z';
    state.mesh = [{ id: 1, kind: 'mesh1d', vertices: [0, 1], meshDimension: 1 }];
    state.subdomains = [
        { id: 1, kind: 'volume', borders: [0, 0.5] },
        { id: 2, kind: 'volume', borders: [0.5, 1] },
        { id: 1, kind: 'surface', x: 0 }
    ];
    state.materials = [{ id: 1, name: 'W', d0: 1e-7, eD: 0.5, kS0: 1e24, eKS: 0.3 }];
    state.species = [
        { id: 1, name: 'H', mobile: true, subdomains: [1] },
        { id: 2, name: 'D', mobile: true }
    ];
    state.sources = [{ id: 1, kind: 'particle', volumeId: 1, speciesId: 1, value: 1e10 }];
    state.initialConditions = [
        { id: 3, kind: 'concentration', volumeId: 1, speciesId: 1, value: 1e18 },
        { id: 5, kind: 'temperature', volumeId: 1, value: 300 }
    ];
    state.boundaryConditions = [{ id: 1, kind: 'fixed-concentration', subdomainId: 1, speciesId: 1, value: 1e18 }];
    state.temperature = [{ id: 1, kind: 'constant', value: 573 }];
    state.exports = [{ id: 1, kind: 'TotalVolume', filename: 'total.csv' }];
    state.enclosures = [];
    state.interfaces = [];
    state.driftTerms = [{ id: 1, kind: 'soret', speciesId: 1, subdomainId: 1, qStar: 0.1 }];
    state.heatProblem = [];
    state.coupledProblem = [];
    state.run = { processes: 2, hosts: ['node1'] };
    state.settings.finalTime = 100;
    state.settings.transient = true;
    state.settings.stepsize = { initialValue: 5, growthFactor: 1.2, cutbackFactor: 0.5 };
    state.settings.petscOptions = { ksp_type: 'gmres', pc_type: 'gamg' };
    state.runHistory = [
        {
            id: 1,
            recordedAt: '2026-01-01T00:00:00.000Z',
            rows: [{ exportId: 1, kind: 'TotalVolume', label: 'Total H', rows: 2, latest: 1 }]
        }
    ];
    return state;
}

const baseOptions = {
    checkpoint: { filename: 'state.bp', timestamp: 3600 },
    finalTime: 7200,
    keepStepsize: true
};

describe('checkpoint restart', () => {
    it('rejects missing files, invalid timestamps, and an empty case', () => {
        const state = createRestartState();
        const missingFile = buildCheckpointRestartState(state, { ...baseOptions, checkpoint: { filename: '' } });
        expect(missingFile.state).toBeUndefined();
        expect(missingFile.errors.join(' ')).toContain('Pick a checkpoint file');

        const badTime = buildCheckpointRestartState(state, { ...baseOptions, checkpoint: { filename: 'state.bp', timestamp: -1 } });
        expect(badTime.errors.join(' ')).toContain('Timestamp');

        const noSpecies = createDefaultFestimState();
        const empty = buildCheckpointRestartState(noSpecies, baseOptions);
        expect(empty.errors.join(' ')).toContain('at least one species');

        const viz = buildCheckpointRestartState(state, { ...baseOptions, checkpoint: { filename: 'state.vtkhdf', timestamp: 0 } });
        expect(viz.errors.join(' ')).toContain('Visualisation formats');
    });

    it('requires a stored name when the species have none', () => {
        const state = createRestartState();
        state.species = [{ id: 1, name: ' ', mobile: true }];
        const unnamed = buildCheckpointRestartState(state, baseOptions);
        expect(unnamed.errors.join(' ')).toContain('stored function name');

        const named = buildCheckpointRestartState(state, {
            ...baseOptions,
            checkpoint: { filename: 'state.h5', name: 'H', timestamp: 10 }
        });
        expect(named.state?.initialConditions.find((entry) => entry.kind === 'concentration')?.checkpoint?.name).toBe('H');
    });

    it('clones the case, replaces concentration ICs per species/volume, and clears history', () => {
        const state = createRestartState();
        const snapshot = JSON.parse(JSON.stringify(state)) as FestimState;
        const result = buildCheckpointRestartState(state, {
            ...baseOptions,
            checkpoint: { filename: 'state.h5', timestamp: 3600 }
        });
        expect(result.errors).toEqual([]);
        expect(result.state).toBeDefined();
        const next = result.state as FestimState;
        expect(state).toEqual(snapshot);

        // Materials, BCs, sources, temperature, exports, enclosures, drift, run
        // config, tolerances, and PETSc options survive the clone.
        expect(next.materials).toEqual(state.materials);
        expect(next.boundaryConditions).toEqual(state.boundaryConditions);
        expect(next.sources).toEqual(state.sources);
        expect(next.temperature).toEqual(state.temperature);
        expect(next.exports).toEqual(state.exports);
        expect(next.enclosures).toEqual(state.enclosures);
        expect(next.interfaces).toEqual(state.interfaces);
        expect(next.driftTerms).toEqual(state.driftTerms);
        expect(next.run).toEqual(state.run);
        expect(next.settings.petscOptions).toEqual(state.settings.petscOptions);

        // Concentration ICs are replaced; the temperature IC stays.
        const concentration = next.initialConditions.filter((entry) => entry.kind === 'concentration');
        const temperatures = next.initialConditions.filter((entry) => entry.kind === 'temperature');
        expect(temperatures).toHaveLength(1);
        expect(concentration).toHaveLength(3);
        expect(concentration.map((entry) => `${entry.speciesId}@${entry.volumeId}`).sort()).toEqual(['1@1', '2@1', '2@2']);
        for (const entry of concentration) {
            expect(entry.checkpoint?.filename).toBe('state.h5');
            expect(entry.checkpoint?.backend).toBe('h5py');
            expect(entry.checkpoint?.timestamp).toBe(3600);
            expect(entry.checkpoint?.meshId).toBe(1);
            expect(entry.checkpoint?.name).toBe(entry.speciesId === 1 ? 'H' : 'D');
        }

        // The new case is transient at the new end time, keeps its stepsize,
        // and starts a fresh run history.
        expect(next.settings.transient).toBe(true);
        expect(next.settings.finalTime).toBe(7200);
        expect(next.settings.stepsize).toEqual(state.settings.stepsize);
        expect(next.runHistory).toEqual([]);

        // Metadata names the case from the project and the checkpoint time.
        expect(next.metadata.name).toBe('Case-restart-3600');
        expect(next.metadata.created).not.toBe(state.metadata.created);
        expect(new Date(next.metadata.created).toString()).not.toBe('Invalid Date');
    });

    it('resets the stepsize when keep-stepsize is off and honors an explicit name', () => {
        const state = createRestartState();
        const result = buildCheckpointRestartState(state, {
            ...baseOptions,
            keepStepsize: false,
            caseName: 'Restart coarse',
            checkpoint: { filename: 'restart.h5', name: 'shared', timestamp: 1 }
        });
        const next = result.state as FestimState;
        expect(next.metadata.name).toBe('Restart coarse');
        expect(next.settings.stepsize).toEqual({ initialValue: 1, milestoneTolerance: 1e-5 });
        expect(next.initialConditions.every((entry) => entry.kind === 'temperature' || entry.checkpoint?.name === 'shared')).toBe(true);
    });

    it('infers the backend from the filename and reports a mismatch', () => {
        const state = createRestartState();
        const bp = buildCheckpointRestartState(state, { ...baseOptions, checkpoint: { filename: 'state.bp', backend: 'h5py' } });
        expect(bp.errors.join(' ')).toContain('does not match');
        const h5 = buildCheckpointRestartState(state, { ...baseOptions, checkpoint: { filename: 'state.h5' } });
        expect(h5.state?.initialConditions.find((entry) => entry.kind === 'concentration')?.checkpoint?.backend).toBe('h5py');
    });

    it('formats defaults and recognizes checkpoint artifacts', () => {
        const state = createRestartState();
        expect(defaultCheckpointRestartCaseName(state, 0)).toBe('Case-restart-0');
        expect(defaultCheckpointRestartFunctionName(state)).toBe('H');
        expect(defaultCheckpointRestartFinalTime(state, 3600)).toBe(100);
        expect(isCheckpointRestartArtifact('/tmp/state.bp')).toBe(true);
        expect(isCheckpointRestartArtifact('/tmp/state.h5')).toBe(true);
        expect(isCheckpointRestartArtifact('/tmp/state.vtkhdf')).toBe(false);
        expect(validateCheckpointRestartOptions(state, baseOptions)).toEqual([]);
    });

    it('emits read_function_from_file initial conditions into the preview', () => {
        const result = buildCheckpointRestartState(createRestartState(), {
            ...baseOptions,
            checkpoint: { filename: 'state.bp', timestamp: 3600 }
        });
        const modelPy = new FestimPythonExporter().generate(result.state as FestimState);
        expect(modelPy).toContain('F.read_function_from_file(filename="state.bp"');
        expect(modelPy).toContain('name="H"');
        expect(modelPy).toContain('name="D"');
        expect(modelPy).toContain('timestamp=3600');
        expect(modelPy).toContain('backend="adios2"');
        expect(modelPy).toContain('mesh=mesh_1.mesh');
        expect(modelPy).toContain('transient=True');
        expect(modelPy).toContain('final_time=7200');
    });
});
