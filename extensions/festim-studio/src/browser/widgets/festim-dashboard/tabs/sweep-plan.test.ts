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
import { createDefaultFestimState, type FestimState } from '../../../../common/festim-state-schema';
import {
    FESTIM_MAX_SWEEP_RUNS,
    absolutizeSweepInputPaths,
    buildFestimSweepPlan,
    describeSweepPath,
    formatSweepValue,
    listSweepPaths,
    sweepDirectorySlug,
    sweepPathKey,
    sweepRunLabel
} from './sweep-plan';

function baseState(): FestimState {
    const state = createDefaultFestimState();
    state.settings.transient = true;
    state.settings.finalTime = 100;
    state.settings.atol = 1e-8;
    state.settings.rtol = 1e-6;
    state.settings.stepsize = { initialValue: 1 };
    state.temperature = [{ id: 1, kind: 'constant', value: 573 }];
    state.boundaryConditions = [
        { id: 1, kind: 'fixed-concentration', name: 'Front', subdomainId: 1, speciesId: 1, value: 1e20 },
        { id: 2, kind: 'particle-flux', subdomainId: 2, speciesId: 1, value: 0 },
        { id: 3, kind: 'henry', subdomainId: 1, h0: 1, eH: 0 }
    ];
    return state;
}

describe('sweep path discovery', () => {
    it('lists the constant scalar paths available on the case', () => {
        const paths = listSweepPaths(baseState());
        expect(paths.map((entry) => sweepPathKey(entry.path))).toEqual([
            'settings-finalTime',
            'settings-atol',
            'settings-rtol',
            'temperature-constant',
            'boundary-condition-value:1',
            'boundary-condition-value:2'
        ]);
        expect(paths[0]).toMatchObject({ label: 'Final time', unit: 's', current: 100 });
        expect(paths[3]).toMatchObject({ label: 'Constant temperature', unit: 'K', current: 573 });
        expect(paths[4].current).toBe(1e20);
    });

    it('omits callable tolerances, non-constant temperature, and value-less BCs', () => {
        const state = baseState();
        state.settings.atol = { kind: 'tCallable', expr: '1e10 if t < 100 else 1e8' };
        state.temperature = [{ id: 1, kind: 'xt', expr: '573 + 0*x' }];
        const paths = listSweepPaths(state);
        expect(paths.map((entry) => sweepPathKey(entry.path))).toEqual([
            'settings-finalTime',
            'settings-rtol',
            'boundary-condition-value:1',
            'boundary-condition-value:2'
        ]);
    });

    it('describes paths and labels values', () => {
        const state = baseState();
        expect(describeSweepPath(state, { kind: 'settings-finalTime' })).toBe('Final time');
        expect(describeSweepPath(state, { kind: 'boundary-condition-value', boundaryConditionId: 1 })).toBe('Front (#1) value');
        expect(sweepPathKey({ kind: 'boundary-condition-value', boundaryConditionId: 1 })).toBe('boundary-condition-value:1');
        expect(sweepRunLabel({ kind: 'settings-finalTime' }, 100)).toBe('finalTime=100s');
        expect(sweepRunLabel({ kind: 'settings-atol' }, 1e-8)).toBe('atol=1e-8');
        expect(sweepRunLabel({ kind: 'settings-rtol' }, 1e-6)).toBe('rtol=0.000001');
        expect(sweepRunLabel({ kind: 'temperature-constant' }, 600)).toBe('T=600K');
        expect(sweepRunLabel({ kind: 'boundary-condition-value', boundaryConditionId: 3 }, 2)).toBe('BC#3=2');
        expect(formatSweepValue(-0)).toBe('0');
    });

    it('sanitizes directory slugs', () => {
        expect(sweepDirectorySlug('T=600K')).toBe('T-600K');
        expect(sweepDirectorySlug(' final time 100 s ')).toBe('final-time-100-s');
        expect(sweepDirectorySlug('***')).toBe('sweep');
    });
});

describe('absolutizeSweepInputPaths', () => {
    it('resolves project-relative mesh, checkpoint, and velocity inputs for a per-run folder', () => {
        const state = baseState();
        state.mesh = [{ id: 1, kind: 'xdmf', volumeFile: 'mesh/volume.xdmf', facetFile: 'mesh/facet.xdmf' }];
        state.temperature = [{ id: 1, kind: 'checkpoint', file: 'state/temperature.bp', checkpointName: 'f', checkpointTimestamp: 0 }];
        state.initialConditions = [
            {
                id: 1,
                kind: 'concentration',
                speciesId: 1,
                volumeId: 1,
                checkpoint: { filename: 'state/initial.h5', name: 'H', timestamp: 0 }
            }
        ];
        state.sources = [
            {
                id: 1,
                kind: 'particle',
                speciesId: 1,
                volumeId: 1,
                checkpoint: { filename: '/abs/source.bp', name: 'H', timestamp: 0 }
            }
        ];
        state.driftTerms = [
            {
                id: 1,
                kind: 'advection',
                speciesId: 1,
                velocity: { kind: 'fem-function', filename: 'fields/velocity.bp' }
            }
        ];
        state.exports = [{ id: 1, kind: 'Profile1D', filename: 'profile.csv', speciesId: 1, subdomainId: 1 }];

        const resolved = absolutizeSweepInputPaths(state, '/project');
        expect(resolved.mesh[0].volumeFile).toBe('/project/mesh/volume.xdmf');
        expect(resolved.mesh[0].facetFile).toBe('/project/mesh/facet.xdmf');
        expect(resolved.temperature[0].file).toBe('/project/state/temperature.bp');
        expect(resolved.initialConditions[0].checkpoint?.filename).toBe('/project/state/initial.h5');
        expect(resolved.sources[0].checkpoint?.filename).toBe('/abs/source.bp');
        expect((resolved.driftTerms[0].velocity as { filename?: string }).filename).toBe('/project/fields/velocity.bp');
        expect(resolved.exports[0].filename).toBe('profile.csv');
        expect(state.mesh[0].volumeFile).toBe('mesh/volume.xdmf');
        expect(resolved).not.toBe(state);
    });

    it('leaves an empty base directory alone', () => {
        const state = baseState();
        state.mesh = [{ id: 1, kind: 'xdmf', volumeFile: 'mesh/volume.xdmf' }];
        const resolved = absolutizeSweepInputPaths(state, '   ');
        expect(resolved.mesh[0].volumeFile).toBe('mesh/volume.xdmf');
    });

    it('recognizes drive-letter and UNC paths as already absolute', () => {
        const state = baseState();
        state.mesh = [{ id: 1, kind: 'xdmf', volumeFile: 'C:\\mesh\\volume.xdmf', facetFile: '\\\\server\\share\\facet.xdmf' }];
        const resolved = absolutizeSweepInputPaths(state, '/project');
        expect(resolved.mesh[0].volumeFile).toBe('C:\\mesh\\volume.xdmf');
        expect(resolved.mesh[0].facetFile).toBe('\\\\server\\share\\facet.xdmf');
    });
});

describe('buildFestimSweepPlan valid plans', () => {
    it('clones the base case once per final-time value', () => {
        const base = baseState();
        const plan = buildFestimSweepPlan(base, { path: { kind: 'settings-finalTime' }, values: [100, 200] });
        expect(plan.errors).toEqual([]);
        expect(plan.name).toBe('Final time sweep');
        expect(plan.pathLabel).toBe('Final time');
        expect(plan.runs.map((run) => run.label)).toEqual(['finalTime=100s', 'finalTime=200s']);
        expect(plan.runs.map((run) => run.directoryName)).toEqual(['run-01-finalTime-100s', 'run-02-finalTime-200s']);
        expect(plan.runs[0].state.settings.finalTime).toBe(100);
        expect(plan.runs[1].state.settings.finalTime).toBe(200);
        expect(base.settings.finalTime).toBe(100);
        expect(plan.runs[0].state).not.toBe(base);
        expect(plan.runs[0].state).not.toBe(plan.runs[1].state);
        expect(plan.warnings).toHaveLength(1);
    });

    it('sweeps tolerances and keeps unrelated fields intact', () => {
        const base = baseState();
        const atol = buildFestimSweepPlan(base, { path: { kind: 'settings-atol' }, values: ['1e-8', '1e-10'] });
        expect(atol.errors).toEqual([]);
        expect(atol.runs.map((run) => run.state.settings.atol)).toEqual([1e-8, 1e-10]);
        expect(atol.runs[1].state.settings.rtol).toBe(1e-6);
        expect(base.settings.atol).toBe(1e-8);

        const rtol = buildFestimSweepPlan(base, { path: { kind: 'settings-rtol' }, values: [1e-6, 1e-8], name: 'Tolerance study' });
        expect(rtol.name).toBe('Tolerance study');
        expect(rtol.runs.map((run) => run.state.settings.rtol)).toEqual([1e-6, 1e-8]);
    });

    it('sweeps the constant temperature', () => {
        const base = baseState();
        const plan = buildFestimSweepPlan(base, { path: { kind: 'temperature-constant' }, values: [600, 700] });
        expect(plan.errors).toEqual([]);
        expect(plan.runs.map((run) => run.label)).toEqual(['T=600K', 'T=700K']);
        expect(plan.runs.map((run) => run.state.temperature[0].value)).toEqual([600, 700]);
        expect(base.temperature[0].value).toBe(573);
    });

    it('sweeps one boundary-condition value only', () => {
        const base = baseState();
        const plan = buildFestimSweepPlan(base, {
            path: { kind: 'boundary-condition-value', boundaryConditionId: 1 },
            values: [1e19, 2e19]
        });
        expect(plan.errors).toEqual([]);
        expect(plan.runs.map((run) => run.label)).toEqual(['BC#1=10000000000000000000', 'BC#1=20000000000000000000']);
        expect(plan.runs.map((run) => run.state.boundaryConditions[0].value)).toEqual([1e19, 2e19]);
        expect(plan.runs[0].state.boundaryConditions[1].value).toBe(0);
        expect(base.boundaryConditions[0].value).toBe(1e20);
    });

    it('caps a valid plan at the maximum run count', () => {
        const values = Array.from({ length: FESTIM_MAX_SWEEP_RUNS }, (_, index) => 10 + index);
        const plan = buildFestimSweepPlan(baseState(), { path: { kind: 'settings-finalTime' }, values });
        expect(plan.errors).toEqual([]);
        expect(plan.runs).toHaveLength(FESTIM_MAX_SWEEP_RUNS);
        expect(new Set(plan.runs.map((run) => run.directoryName)).size).toBe(FESTIM_MAX_SWEEP_RUNS);
    });
});

describe('buildFestimSweepPlan guards', () => {
    it('rejects empty, invalid, duplicate, and oversized value lists', () => {
        const path = { kind: 'settings-finalTime' as const };
        expect(buildFestimSweepPlan(baseState(), { path, values: [] }).errors).toContain('Add at least one value.');
        expect(buildFestimSweepPlan(baseState(), { path, values: ['', '  '] }).errors).toContain('Value 1 is empty.');
        expect(buildFestimSweepPlan(baseState(), { path, values: ['abc'] }).errors).toContain('Value 1 (abc) is not a number.');

        const duplicate = buildFestimSweepPlan(baseState(), { path, values: [200, '200'] });
        expect(duplicate.errors).toContain('Values must be unique; 200 is repeated.');
        expect(duplicate.runs).toEqual([]);

        const tooMany = buildFestimSweepPlan(baseState(), {
            path,
            values: Array.from({ length: FESTIM_MAX_SWEEP_RUNS + 1 }, (_, index) => 10 + index)
        });
        expect(tooMany.runs).toEqual([]);
        expect(tooMany.errors.some((error) => error.includes('at most 8 values'))).toBe(true);
    });

    it('rejects values outside the path domain', () => {
        expect(buildFestimSweepPlan(baseState(), { path: { kind: 'settings-finalTime' }, values: [0] }).errors).toContain(
            'Final time must be positive (got 0).'
        );
        expect(buildFestimSweepPlan(baseState(), { path: { kind: 'settings-atol' }, values: [-1] }).errors).toContain(
            'Absolute tolerance (atol) must be positive (got -1).'
        );
        expect(buildFestimSweepPlan(baseState(), { path: { kind: 'temperature-constant' }, values: [0] }).errors).toContain(
            'Temperature must be positive Kelvin (got 0).'
        );
    });

    it('rejects paths that cannot be swept as constants', () => {
        const steady = baseState();
        steady.settings.transient = false;
        expect(buildFestimSweepPlan(steady, { path: { kind: 'settings-finalTime' }, values: [10] }).errors[0]).toContain(
            'only applies to transient problems'
        );

        const callableAtol = baseState();
        callableAtol.settings.atol = { kind: 'tCallable', expr: '1e-8' };
        expect(buildFestimSweepPlan(callableAtol, { path: { kind: 'settings-atol' }, values: [1e-8] }).errors[0]).toContain(
            'time-dependent expression'
        );

        const callableRtol = baseState();
        callableRtol.settings.rtol = { kind: 'tCallable', expr: '1e-6' };
        expect(buildFestimSweepPlan(callableRtol, { path: { kind: 'settings-rtol' }, values: [1e-6] }).errors[0]).toContain(
            'time-dependent expression'
        );

        const spatialTemperature = baseState();
        spatialTemperature.temperature = [{ id: 1, kind: 'xt', expr: '573 + 0*x' }];
        expect(buildFestimSweepPlan(spatialTemperature, { path: { kind: 'temperature-constant' }, values: [600] }).errors[0]).toContain(
            'Set a constant temperature'
        );

        expect(buildFestimSweepPlan(baseState(), { path: { kind: 'boundary-condition-value' }, values: [1] }).errors[0]).toContain(
            'Pick a boundary condition'
        );
        expect(
            buildFestimSweepPlan(baseState(), { path: { kind: 'boundary-condition-value', boundaryConditionId: 99 }, values: [1] })
                .errors[0]
        ).toContain('was not found');
        expect(
            buildFestimSweepPlan(baseState(), { path: { kind: 'boundary-condition-value', boundaryConditionId: 3 }, values: [1] }).errors[0]
        ).toContain('has no constant value');
        const callableBc = baseState();
        callableBc.boundaryConditions[1].value = { kind: 'tCallable', expr: '1e20' };
        expect(
            buildFestimSweepPlan(callableBc, { path: { kind: 'boundary-condition-value', boundaryConditionId: 2 }, values: [1] }).errors[0]
        ).toContain('has no constant value');
    });

    it('rejects a non-positive fixed-temperature BC value', () => {
        const state = baseState();
        state.boundaryConditions.push({
            id: 4,
            kind: 'fixed-temperature',
            name: 'Wall',
            subdomainId: 2,
            value: 600
        });
        expect(
            buildFestimSweepPlan(state, { path: { kind: 'boundary-condition-value', boundaryConditionId: 4 }, values: [0] }).errors
        ).toContain('Fixed temperature must be positive Kelvin (got 0).');
    });
});
