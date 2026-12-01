// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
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
import { createDefaultFestimState, type FestimState } from '../../common/festim-state-schema';
import {
    APPLY_FESTIM_RUN_PLAN,
    buildFestimRunPlanPreview,
    parseFestimRunPlanCommandArgs,
    parseFestimRunPlanInput,
    toFestimSweepPath,
    type FestimRunPlanEnvironment
} from './festim-run-plan';

const WORKSPACE = '/workspace';
const CASE_PATH = '/workspace/cases/case.nuke-festim';
const READY_ENVIRONMENT: FestimRunPlanEnvironment = {
    ready: true,
    missingPackages: [],
    environment: { name: 'nuke', type: 'conda', version: '2026.1' },
    pythonCommand: '/workspace/envs/nuke/bin/python'
};

function baseState(): FestimState {
    const state = createDefaultFestimState();
    state.metadata.name = 'Permeation case';
    state.mesh = [{ id: 1, kind: 'mesh1d', vertices: [0, 0.5, 1], coordinateSystem: 'cartesian' }];
    state.settings.transient = true;
    state.settings.finalTime = 100;
    state.settings.atol = 1e-8;
    state.settings.rtol = 1e-6;
    state.temperature = [{ id: 1, kind: 'constant', value: 573 }];
    state.boundaryConditions = [{ id: 1, kind: 'fixed-concentration', name: 'Front', subdomainId: 1, speciesId: 1, value: 1e20 }];
    state.exports = [{ id: 1, kind: 'TotalVolume', name: 'Inventory', filename: 'inventory.csv', volumeId: 1, speciesId: 1 }];
    return state;
}

function request(input: unknown) {
    const parsed = parseFestimRunPlanInput(input);
    if (!parsed.ok) {
        throw new Error(parsed.message);
    }
    return parsed.request;
}

function preview(
    state: FestimState,
    input: unknown,
    options: { projectPath?: string; environment?: FestimRunPlanEnvironment; dirty?: boolean } = {}
) {
    const environment = options.environment ?? READY_ENVIRONMENT;
    return buildFestimRunPlanPreview({
        state,
        ...(options.projectPath !== undefined ? { projectPath: options.projectPath } : {}),
        workspaceRoots: [WORKSPACE],
        environment,
        request: request(input),
        ...(options.dirty !== undefined ? { dirty: options.dirty } : {})
    });
}

describe('parseFestimRunPlanInput', () => {
    it('accepts serial, MPI, and labeled sweep plans', () => {
        expect(parseFestimRunPlanInput({ processes: 1 })).toEqual({
            ok: true,
            request: { processes: 1, hostsProvided: false }
        });
        expect(parseFestimRunPlanInput({ processes: 4, hosts: [' node1 ', 'node2', 'node1'], save: true })).toEqual({
            ok: true,
            request: {
                processes: 4,
                hosts: ['node1', 'node2'],
                hostsProvided: true,
                save: true
            }
        });
        const sweep = parseFestimRunPlanInput({
            sweep: { path: 'finalTime', values: [60, 120], labels: ['one minute', 'two minutes'] }
        });
        expect(sweep.ok).toBe(true);
        if (sweep.ok) {
            expect(sweep.request.sweep).toMatchObject({
                pathId: 'finalTime',
                path: { kind: 'settings-finalTime' },
                values: [60, 120],
                labels: ['one minute', 'two minutes']
            });
        }
        const bc = parseFestimRunPlanInput({ sweep: { path: 'bcValue', targetId: 3, values: [0, 1] } });
        expect(bc.ok).toBe(true);
        if (bc.ok) {
            expect(bc.request.sweep?.path).toEqual({ kind: 'boundary-condition-value', boundaryConditionId: 3 });
        }
    });

    it('rejects invalid processes, hosts, targets, labels, and raw solver input', () => {
        expect(parseFestimRunPlanInput({ processes: 0 }).ok).toBe(false);
        expect(parseFestimRunPlanInput({ processes: 129 }).ok).toBe(false);
        expect(parseFestimRunPlanInput({ processes: 2.5 }).ok).toBe(false);
        expect(parseFestimRunPlanInput({ hosts: 'node1' }).ok).toBe(false);
        expect(parseFestimRunPlanInput({ hosts: ['bad host'] }).ok).toBe(false);
        expect(parseFestimRunPlanInput({ hosts: ['node1;rm -rf /'] }).ok).toBe(false);
        expect(parseFestimRunPlanInput({ sweep: { path: 'bcValue', values: [1] } }).ok).toBe(false);
        expect(parseFestimRunPlanInput({ sweep: { path: 'finalTime', values: [] } }).ok).toBe(false);
        expect(parseFestimRunPlanInput({ sweep: { path: 'finalTime', values: [1, 2], labels: ['one'] } }).ok).toBe(false);
        expect(parseFestimRunPlanInput({ sweep: { path: 'finalTime', values: [1], labels: ['one', 'one'] } }).ok).toBe(false);
        expect(parseFestimRunPlanInput({ sweep: { path: 'atol', values: [1], targetId: 2 } }).ok).toBe(false);
        expect(parseFestimRunPlanInput({ modelPy: 'import festim as F' }).ok).toBe(false);
        expect(parseFestimRunPlanInput({ command: 'mpirun -np 4 python model.py' }).ok).toBe(false);
    });

    it('maps every supported sweep path', () => {
        expect(toFestimSweepPath('finalTime')).toEqual({ kind: 'settings-finalTime' });
        expect(toFestimSweepPath('atol')).toEqual({ kind: 'settings-atol' });
        expect(toFestimSweepPath('rtol')).toEqual({ kind: 'settings-rtol' });
        expect(toFestimSweepPath('temperature')).toEqual({ kind: 'temperature-constant' });
        expect(toFestimSweepPath('bcValue', 4)).toEqual({ kind: 'boundary-condition-value', boundaryConditionId: 4 });
        expect(toFestimSweepPath('bcValue')).toBeUndefined();
    });
});

describe('parseFestimRunPlanCommandArgs', () => {
    it('accepts a display plan and an empty command', () => {
        expect(parseFestimRunPlanCommandArgs(undefined)).toEqual({ ok: true });
        expect(
            parseFestimRunPlanCommandArgs({
                processes: 2,
                hosts: ['node1'],
                label: ' AI sweep ',
                sweep: { path: 'temperature', values: [500, 600], labels: ['cold', 'hot'], name: 'Temperature study' }
            })
        ).toEqual({
            ok: true,
            plan: {
                processes: 2,
                hosts: ['node1'],
                label: 'AI sweep',
                sweep: {
                    path: 'temperature',
                    values: [500, 600],
                    labels: ['cold', 'hot'],
                    name: 'Temperature study'
                }
            }
        });
    });

    it('rejects bad command arguments', () => {
        expect(parseFestimRunPlanCommandArgs({ processes: 0 }).ok).toBe(false);
        expect(parseFestimRunPlanCommandArgs({ label: '   ' }).ok).toBe(false);
        expect(parseFestimRunPlanCommandArgs({ sweep: { path: 'finalTime', values: [] } }).ok).toBe(false);
    });
});

describe('buildFestimRunPlanPreview', () => {
    it('plans a serial run and returns a truthful change set without mutating the case', () => {
        const state = baseState();
        const before = JSON.stringify(state);
        const planned = preview(state, { processes: 1 }, { projectPath: CASE_PATH });

        expect(JSON.stringify(state)).toBe(before);
        expect(planned.ready).toBe(true);
        expect(planned.casePath).toBe(CASE_PATH);
        expect(planned.artifactDirectory).toBe('/workspace/cases');
        expect(planned.save).toBe(false);
        expect(planned.execution).toMatchObject({ processes: 1, save: false });
        expect(planned.changeSet).toMatchObject({
            title: 'FESTIM run plan',
            applyCapability: APPLY_FESTIM_RUN_PLAN
        });
        const paths = planned.changeSet?.changes.map((change) => change.path);
        expect(paths).toContain('run.processes');
        expect(paths).toContain('run.artifactDirectory');
        expect(planned.changeSet?.changes.find((change) => change.path === 'run.processes')).toMatchObject({
            before: 1,
            after: 1
        });
    });

    it('plans MPI runs with normalized hosts and a host change', () => {
        const planned = preview(baseState(), { processes: 4, hosts: [' node1 ', 'node2', 'node1'] }, { projectPath: CASE_PATH });

        expect(planned.ready).toBe(true);
        expect(planned.execution).toMatchObject({ processes: 4, hosts: ['node1', 'node2'] });
        expect(planned.changeSet?.changes.find((change) => change.path === 'run.hosts')).toMatchObject({
            kind: 'update',
            after: ['node1', 'node2']
        });
    });

    it('plans a bounded sweep with custom labels and per-run folders', () => {
        const planned = preview(
            baseState(),
            {
                processes: 1,
                sweep: { path: 'finalTime', values: [60, 120], labels: ['short', 'long'] }
            },
            { projectPath: CASE_PATH }
        );

        expect(planned.ready).toBe(true);
        expect(planned.artifactDirectory).toBe('/workspace/cases/sweep-runs');
        expect(planned.sweep).toMatchObject({
            path: 'finalTime',
            pathLabel: 'Final time',
            values: [60, 120],
            labels: ['short', 'long']
        });
        expect(planned.sweep?.runs.map((run) => run.label)).toEqual(['short', 'long']);
        expect(planned.sweep?.runs.every((run) => run.directoryName.startsWith('run-'))).toBe(true);
        const sweepChange = planned.changeSet?.changes.find((change) => change.path === 'run.sweep');
        expect(sweepChange?.kind).toBe('add');
        expect(sweepChange?.after).toMatchObject({ path: 'finalTime', values: [60, 120], labels: ['short', 'long'] });
    });

    it('blocks an environment that is not ready', () => {
        const planned = preview(
            baseState(),
            { processes: 1 },
            {
                projectPath: CASE_PATH,
                environment: { ready: false, missingPackages: ['festim', 'dolfinx'], error: 'Missing packages' }
            }
        );

        expect(planned.ready).toBe(false);
        expect(planned.blockers.join(' ')).toContain('Missing required FESTIM packages: festim, dolfinx');
        expect(planned.changeSet).toBeUndefined();
    });

    it('blocks a parallel guard refusal before any run is planned', () => {
        const state = baseState();
        state.subdomains = [{ id: 3, name: 'interior manifold', dim: 1, placement: 'interior' }] as unknown as FestimState['subdomains'];
        const planned = preview(state, { processes: 2 }, { projectPath: CASE_PATH });

        expect(planned.ready).toBe(false);
        expect(planned.blockers.join(' ')).toContain('Interior manifolds cannot be used in parallel');
        expect(planned.changeSet).toBeUndefined();
    });

    it('rejects a sweep the Results planner would reject', () => {
        const state = baseState();
        state.settings.transient = false;
        const planned = preview(state, { sweep: { path: 'finalTime', values: [60, 120] } }, { projectPath: CASE_PATH });

        expect(planned.ready).toBe(false);
        expect(planned.blockers.join(' ')).toContain('Final time only applies to transient problems');
        expect(planned.changeSet).toBeUndefined();
    });

    it('rejects a case path outside the workspace or not loaded', () => {
        const outside = preview(baseState(), { casePath: '/elsewhere/case.nuke-festim' }, { projectPath: CASE_PATH });
        expect(outside.ready).toBe(false);
        expect(outside.blockers.join(' ')).toContain('casePath must be inside the workspace');

        const other = preview(baseState(), { casePath: '/workspace/cases/other.nuke-festim' }, { projectPath: CASE_PATH });
        expect(other.ready).toBe(false);
        expect(other.blockers.join(' ')).toContain('casePath is not the loaded case');

        const missing = preview(baseState(), { casePath: CASE_PATH });
        expect(missing.ready).toBe(false);
        expect(missing.blockers.join(' ')).toContain('casePath is not the loaded case');
    });

    it('requires a save for an unsaved case and plans the workspace artifact root', () => {
        const blocked = preview(baseState(), { processes: 1, save: false });
        expect(blocked.ready).toBe(false);
        expect(blocked.blockers.join(' ')).toContain('Save the project or set save to true');

        const planned = preview(baseState(), { processes: 1 });
        expect(planned.ready).toBe(true);
        expect(planned.casePath).toBeNull();
        expect(planned.saveRequired).toBe(true);
        expect(planned.save).toBe(true);
        expect(planned.artifactDirectory).toBe(WORKSPACE);
        expect(planned.warnings.join(' ')).toContain('saved into the workspace root');
    });

    it('warns about an unsaved saved-case edit without claiming the file is updated', () => {
        const planned = preview(baseState(), { processes: 1 }, { projectPath: CASE_PATH, dirty: true });
        expect(planned.ready).toBe(true);
        expect(planned.warnings.join(' ')).toContain('run uses the in-memory case');
    });

    it('validates a targeted constant temperature', () => {
        const state = baseState();
        state.temperature = [
            { id: 1, kind: 'constant', value: 573 },
            { id: 2, kind: 'constant', value: 700 }
        ];
        const mismatch = preview(state, { sweep: { path: 'temperature', targetId: 2, values: [650, 750] } }, { projectPath: CASE_PATH });
        expect(mismatch.ready).toBe(false);
        expect(mismatch.blockers.join(' ')).toContain('targets the first constant definition (#1)');

        const missing = preview(state, { sweep: { path: 'temperature', targetId: 9, values: [650, 750] } }, { projectPath: CASE_PATH });
        expect(missing.ready).toBe(false);
        expect(missing.blockers.join(' ')).toContain('Temperature definition #9 was not found');
    });
});
