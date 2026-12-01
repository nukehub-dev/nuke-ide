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
import { createDefaultFestimState, validateFestimState } from '../../common/festim-state-schema';
import type { FestimState } from '../../common/festim-state-schema';
import type { FestimChangeScope } from './festim-change-proposal-service';
import { buildFestimScopePreview, festimScopeAdapter, writeFestimScopeSlice } from './festim-scope-adapters';

function baseState(): FestimState {
    const state = createDefaultFestimState();
    state.mesh = [{ id: 1, kind: 'mesh1d', coordinateSystem: 'cartesian', vertices: [0, 0.001], meshDimension: 1 }];
    state.subdomains = [
        { id: 1, kind: 'volume', name: 'bulk', borders: [0, 0.001], materialId: 1 },
        { id: 1, kind: 'surface', name: 'left', x: 0 }
    ];
    state.materials = [
        {
            id: 1,
            name: 'Tungsten',
            d0: 1e-7,
            eD: 0.5,
            solubilityLaw: 'none',
            thermalConductivity: 170,
            density: 19300,
            heatCapacity: 130
        }
    ];
    state.species = [{ id: 1, name: 'H', mobile: true }];
    state.settings.transient = true;
    state.settings.finalTime = 100;
    return state;
}

function cloneState(state: FestimState): FestimState {
    return JSON.parse(JSON.stringify(state)) as FestimState;
}

function build(scope: FestimChangeScope, input: unknown, state: FestimState = baseState()): ReturnType<typeof buildFestimScopePreview> {
    return buildFestimScopePreview(state, scope, input);
}

function applySlice(state: FestimState, scope: FestimChangeScope, after: unknown): FestimState {
    const next = cloneState(state);
    writeFestimScopeSlice(next, scope, after);
    return next;
}

function expectValid(state: FestimState): void {
    const result = validateFestimState(state);
    expect(result.issues.filter((issue) => issue.severity === 'error')).toEqual([]);
    expect(result.valid).toBe(true);
}

describe('FESTIM scope adapters', () => {
    it('covers only the new scopes and leaves the original six to their capabilities', () => {
        for (const scope of [
            'sources',
            'initialConditions',
            'temperature',
            'heatProblem',
            'coupledProblem',
            'driftTerms',
            'interfaces',
            'manifolds',
            'exports'
        ] as const) {
            expect(festimScopeAdapter(scope)?.scope).toBe(scope);
        }
        for (const scope of ['materials', 'species', 'boundaryConditions', 'settings', 'mesh', 'enclosures'] as const) {
            expect(festimScopeAdapter(scope)).toBeUndefined();
        }
    });

    it('adds, updates, and removes sources with immutable kinds and no-op rejection', () => {
        const state = baseState();
        const added = build(
            'sources',
            {
                actions: [
                    {
                        action: 'add',
                        source: {
                            kind: 'particle',
                            name: 'implant',
                            volumeId: 1,
                            speciesId: 1,
                            value: { kind: 'spatial', expr: 'ufl.exp(-x[0] / 1e-3)', args: ['x'] }
                        }
                    }
                ]
            },
            state
        );
        expect(added.changes).toEqual([expect.objectContaining({ path: 'sources.1', kind: 'add' })]);
        const withSource = applySlice(state, 'sources', added.after);
        expect(withSource.sources).toHaveLength(1);
        expectValid(withSource);

        const updated = build('sources', { actions: [{ action: 'update', sourceId: 1, updates: { value: 2e20 } }] }, withSource);
        const afterUpdate = applySlice(withSource, 'sources', updated.after);
        expect(afterUpdate.sources[0].value).toBe(2e20);
        expectValid(afterUpdate);

        expect(() => build('sources', { actions: [{ action: 'update', sourceId: 1, updates: { kind: 'heat' } }] }, withSource)).toThrow(
            /kind cannot be changed/
        );
        expect(() => build('sources', { actions: [{ action: 'update', sourceId: 9, updates: { name: 'x' } }] }, withSource)).toThrow(
            /does not exist/
        );
        expect(() => build('sources', { actions: [{ action: 'update', sourceId: 1, updates: { name: 'implant' } }] }, withSource)).toThrow(
            /would not change/
        );

        const removed = build('sources', { actions: [{ action: 'remove', sourceId: 1 }] }, afterUpdate);
        expect(removed.changes[0]).toMatchObject({ path: 'sources.1', kind: 'remove' });
        expect(applySlice(afterUpdate, 'sources', removed.after).sources).toEqual([]);
    });

    it('rejects checkpoint/value conflicts and temperature-dependent heat sources', () => {
        expect(() =>
            build('sources', {
                actions: [{ action: 'add', source: { kind: 'particle', checkpoint: { filename: 'restart.h5', name: 'H' }, value: 1 } }]
            })
        ).toThrow(/checkpoint takes precedence/);

        const checkpointed = build('sources', {
            actions: [
                {
                    action: 'add',
                    source: {
                        kind: 'particle',
                        name: 'restart',
                        volumeId: 1,
                        speciesId: 1,
                        checkpoint: { filename: 'restart.h5', name: 'H' }
                    }
                }
            ]
        });
        const state = applySlice(baseState(), 'sources', checkpointed.after);
        expect(() => build('sources', { actions: [{ action: 'update', sourceId: 1, updates: { value: 1e20 } }] }, state)).toThrow(
            /checkpoint takes precedence/
        );
        expect(() =>
            build('sources', {
                actions: [{ action: 'add', source: { kind: 'heat', value: { kind: 'callable', expr: '1e8 * T', args: ['T'] } } }]
            })
        ).toThrow(/must not depend on temperature/);
        expect(() => build('sources', { actions: [{ action: 'add', source: { kind: 'heat', value: '1e8 * T' } }] })).toThrow(
            /must not depend on temperature/
        );
        expect(() =>
            build('sources', {
                actions: [{ action: 'add', source: { kind: 'particle', value: { kind: 'callable', expr: 'x[0]', args: ['t'] } } }]
            })
        ).toThrow(/t-only/);
        expect(() =>
            build('sources', {
                actions: [{ action: 'add', source: { kind: 'particle', checkpoint: { filename: 'restart.xdmf', name: 'H' } } }]
            })
        ).toThrow(/checkpoint file/);
    });

    it('adds and updates initial conditions and keeps temperature ICs x-only', () => {
        const added = build('initialConditions', {
            actions: [{ action: 'add', initialCondition: { kind: 'concentration', name: 'zero', volumeId: 1, speciesId: 1, value: 0 } }]
        });
        const state = applySlice(baseState(), 'initialConditions', added.after);
        expect(state.initialConditions).toEqual([expect.objectContaining({ kind: 'concentration', value: 0 })]);
        expectValid(state);

        expect(() =>
            build(
                'initialConditions',
                {
                    actions: [{ action: 'update', initialConditionId: 1, updates: { kind: 'temperature' } }]
                },
                state
            )
        ).toThrow(/kind cannot be changed/);
        expect(() =>
            build('initialConditions', {
                actions: [{ action: 'add', initialCondition: { kind: 'temperature', value: { kind: 'tCallable', expr: '300 + t' } } }]
            })
        ).toThrow(/does not allow a time callable/);
        expect(() =>
            build('initialConditions', {
                actions: [
                    {
                        action: 'add',
                        initialCondition: { kind: 'concentration', checkpoint: { filename: 'ic.bp', name: 'H' }, value: 1 }
                    }
                ]
            })
        ).toThrow(/checkpoint takes precedence/);
        const removed = build('initialConditions', { actions: [{ action: 'remove', initialConditionId: 1 }] }, state);
        expect(applySlice(state, 'initialConditions', removed.after).initialConditions).toEqual([]);
    });

    it('authors one temperature definition and rejects kind changes and T arguments', () => {
        const constant = build('temperature', { actions: [{ action: 'add', temperature: { kind: 'constant', value: 573 } }] });
        const state = applySlice(baseState(), 'temperature', constant.after);
        expect(state.temperature).toEqual([expect.objectContaining({ kind: 'constant', value: 573 })]);
        expectValid(state);

        expect(() => build('temperature', { actions: [{ action: 'add', temperature: { kind: 'constant', value: 600 } }] }, state)).toThrow(
            /at most 1 temperature/
        );
        expect(() => build('temperature', { actions: [{ action: 'update', temperatureId: 1, updates: { kind: 'xt' } }] }, state)).toThrow(
            /kind cannot be changed/
        );
        expect(() =>
            build('temperature', {
                actions: [{ action: 'add', temperature: { kind: 'xt', expr: '573 + T', args: ['T'] } }]
            })
        ).toThrow(/x and t only/);
        expect(() =>
            build('temperature', {
                actions: [{ action: 'add', temperature: { kind: 'xt', expr: '573 + x[0]', args: ['t'] } }]
            })
        ).toThrow(/cannot reference x/);

        const checkpoint = build('temperature', {
            actions: [
                { action: 'add', temperature: { kind: 'checkpoint', file: 'heat.h5', checkpointName: 'f', checkpointBackend: 'h5py' } }
            ]
        });
        expect(applySlice(baseState(), 'temperature', checkpoint.after).temperature[0]).toMatchObject({
            kind: 'checkpoint',
            checkpointBackend: 'h5py'
        });
        expect(() =>
            build('temperature', {
                actions: [{ action: 'add', temperature: { kind: 'checkpoint', file: 'heat.h5', checkpointBackend: 'adios2' } }]
            })
        ).toThrow(/does not match/);

        const removed = build('temperature', { actions: [{ action: 'remove', temperatureId: 1 }] }, state);
        expect(applySlice(state, 'temperature', removed.after).temperature).toEqual([]);
    });

    it('authors heat problems with bounded settings and degree-1 enforcement', () => {
        const added = build('heatProblem', {
            actions: [{ action: 'add', heatProblem: { name: 'Heat', transient: true, finalTime: 100, settings: { atol: 1e10 } } }]
        });
        const state = applySlice(baseState(), 'heatProblem', added.after);
        expect(state.heatProblem[0]).toMatchObject({ name: 'Heat', transient: true, finalTime: 100 });
        expect(state.heatProblem[0].settings?.atol).toBe(1e10);
        expect(state.heatProblem[0].settings?.rtol).toBe(baseState().settings.rtol);
        expectValid(state);

        expect(() =>
            build('heatProblem', { actions: [{ action: 'add', heatProblem: { name: 'Second', transient: false } }] }, state)
        ).toThrow(/at most one heat problem/);
        expect(() => build('heatProblem', { actions: [{ action: 'add', heatProblem: { transient: true } }] })).toThrow(/needs finalTime/);
        expect(() =>
            build('heatProblem', { actions: [{ action: 'add', heatProblem: { transient: false, settings: { elementDegree: 2 } } }] })
        ).toThrow(/degree 1/);
        expect(() =>
            build('heatProblem', { actions: [{ action: 'add', heatProblem: { transient: false, settings: { petscOptions: {} } } }] })
        ).toThrow(/petscOptions/);

        const updated = build('heatProblem', { actions: [{ action: 'update', heatProblemId: 1, updates: { handoff: true } }] }, state);
        expect(applySlice(state, 'heatProblem', updated.after).heatProblem[0].handoff).toBe(true);
        const removed = build('heatProblem', { actions: [{ action: 'remove', heatProblemId: 1 }] }, state);
        expect(applySlice(state, 'heatProblem', removed.after).heatProblem).toEqual([]);
    });

    it('authors coupled problems and enforces matching final times and transient settings', () => {
        const added = build('coupledProblem', {
            actions: [
                {
                    action: 'add',
                    coupledProblem: { name: 'Coupled', nonMatchingMeshes: true, finalTime: 100, heatFinalTime: 100, hydrogenFinalTime: 100 }
                }
            ]
        });
        const state = applySlice(baseState(), 'coupledProblem', added.after);
        expect(state.coupledProblem[0]).toMatchObject({ name: 'Coupled', finalTime: 100 });
        expectValid(state);

        expect(() =>
            build('coupledProblem', {
                actions: [{ action: 'add', coupledProblem: { finalTime: 100, heatFinalTime: 50 } }]
            })
        ).toThrow(/final times must match/);
        expect(() =>
            build('coupledProblem', {
                actions: [{ action: 'add', coupledProblem: { heatSettings: { transient: false } } }]
            })
        ).toThrow(/stay transient/);
        expect(() =>
            build('coupledProblem', { actions: [{ action: 'add', coupledProblem: { heatStepsize: { initialValue: -1 } } }] })
        ).toThrow(/greater than 0/);

        const updated = build(
            'coupledProblem',
            { actions: [{ action: 'update', coupledProblemId: 1, updates: { heatSettings: { atol: 1e10 } } }] },
            state
        );
        const afterUpdate = applySlice(state, 'coupledProblem', updated.after);
        expect(afterUpdate.coupledProblem[0].heatSettings?.atol).toBe(1e10);
        expect(afterUpdate.coupledProblem[0].heatSettings?.rtol).toBe(baseState().settings.rtol);
        const removed = build('coupledProblem', { actions: [{ action: 'remove', coupledProblemId: 1 }] }, afterUpdate);
        expect(applySlice(afterUpdate, 'coupledProblem', removed.after).coupledProblem).toEqual([]);
    });

    it('authors drift terms with immutable kinds and kind-specific required fields', () => {
        const soret = build('driftTerms', {
            actions: [{ action: 'add', driftTerm: { kind: 'soret', name: 'Soret', speciesId: 1, subdomainId: 1, qStar: 0.1 } }]
        });
        const state = applySlice(baseState(), 'driftTerms', soret.after);
        expect(state.driftTerms[0]).toMatchObject({ kind: 'soret', qStar: 0.1 });
        expectValid(state);

        expect(() => build('driftTerms', { actions: [{ action: 'add', driftTerm: { kind: 'soret' } }] })).toThrow(/heat of transport/);
        expect(() => build('driftTerms', { actions: [{ action: 'update', driftTermId: 1, updates: { kind: 'stress' } }] }, state)).toThrow(
            /kind cannot be changed/
        );
        expect(() =>
            build('driftTerms', {
                actions: [{ action: 'add', driftTerm: { kind: 'advection', velocity: { kind: 'callable', expr: 'x[0]', args: ['x'] } } }]
            })
        ).toThrow(/only be a function of time/);
        expect(() =>
            build('driftTerms', { actions: [{ action: 'add', driftTerm: { kind: 'stress', partialMolarVolume: 2e-6 } }] })
        ).toThrow(/hydrostatic stress/);

        const candidate = applySlice(
            baseState(),
            'driftTerms',
            build('driftTerms', {
                actions: [{ action: 'add', driftTerm: { kind: 'soret', qStar: 0 } }]
            }).after
        );
        const warnings = validateFestimState(candidate).issues.filter(
            (issue) => issue.severity === 'warning' && issue.category === 'driftTerms'
        );
        expect(warnings.map((issue) => issue.code)).toContain('zero-velocity');
        const removed = build('driftTerms', { actions: [{ action: 'remove', driftTermId: 1 }] }, state);
        expect(applySlice(state, 'driftTerms', removed.after).driftTerms).toEqual([]);
    });

    it('authors interfaces with two distinct volumes and a free facet id', () => {
        const extended = baseState();
        extended.mesh[0].vertices = [0, 0.001, 0.002];
        extended.problemKind = 'discontinuous';
        extended.subdomains = [
            { id: 1, kind: 'volume', name: 'bulk', borders: [0, 0.001], materialId: 1 },
            { id: 2, kind: 'volume', name: 'coating', borders: [0.001, 0.002] },
            { id: 1, kind: 'surface', name: 'left', x: 0 },
            { id: 3, kind: 'volume', name: 'gb', dim: 0 }
        ];
        extended.species = [{ id: 1, name: 'H', mobile: true, subdomains: [1, 2] }];
        const added = build(
            'interfaces',
            { actions: [{ action: 'add', interface: { name: 'Stack', subdomains: [1, 2], method: 'penalty', penaltyTerm: 10 } }] },
            extended
        );
        const state = applySlice(extended, 'interfaces', added.after);
        expect(state.interfaces[0]).toMatchObject({ id: 4, subdomains: [1, 2], method: 'penalty' });

        expect(() => build('interfaces', { actions: [{ action: 'add', interface: { subdomains: [1] } }] }, state)).toThrow(/exactly two/);
        expect(() => build('interfaces', { actions: [{ action: 'add', interface: { subdomains: [1, 1] } }] }, state)).toThrow(
            /two distinct/
        );
        expect(() => build('interfaces', { actions: [{ action: 'add', interface: { subdomains: [1, 9] } }] }, state)).toThrow(
            /not a defined volume/
        );
        expect(() =>
            build('interfaces', { actions: [{ action: 'add', interface: { subdomains: [1, 2], mode: 'reaction' } }] }, state)
        ).toThrow(/needs kPlus and kMinus/);
        expect(() =>
            build(
                'interfaces',
                {
                    actions: [
                        {
                            action: 'add',
                            interface: { subdomains: [1, 2], mode: 'reaction', kPlus: 1, kMinus: 1, reactants: [9] }
                        }
                    ]
                },
                state
            )
        ).toThrow(/unknown species/);

        const removed = build('interfaces', { actions: [{ action: 'remove', interfaceId: 4 }] }, state);
        expect(applySlice(state, 'interfaces', removed.after).interfaces).toEqual([]);
    });

    it('edits only dim-set manifolds, placement, material, and species restrictions', () => {
        const state = baseState();
        state.subdomains.push({ id: 2, kind: 'volume', name: 'gb', dim: 0 });
        const slice = festimScopeAdapter('manifolds')!.read(state) as { entries: unknown[]; restrictions: Record<string, number[]> };
        expect(slice.entries).toHaveLength(1);
        expect(slice.restrictions['1']).toEqual([]);

        const updated = build(
            'manifolds',
            {
                actions: [
                    {
                        action: 'update',
                        manifoldId: 2,
                        updates: { name: 'grain-boundary', placement: 'interior', materialId: 1, speciesIds: [1] }
                    }
                ]
            },
            state
        );
        expect(updated.changes.map((change) => change.path)).toEqual(expect.arrayContaining(['subdomains.2', 'species.1.subdomains']));
        const afterUpdate = applySlice(state, 'manifolds', updated.after);
        expect(afterUpdate.subdomains.find((entry) => entry.id === 2)).toMatchObject({
            name: 'grain-boundary',
            dim: 0,
            placement: 'interior',
            materialId: 1
        });
        expect(afterUpdate.species[0].subdomains).toEqual([2]);

        expect(() => build('manifolds', { actions: [{ action: 'add', manifold: { kind: 'volume', dim: 0 } }] }, state)).toThrow(
            /created in the Manifolds tab/
        );
        expect(() => build('manifolds', { actions: [{ action: 'update', manifoldId: 1, updates: { name: 'bulk' } }] }, state)).toThrow(
            /only subdomains with dim/
        );
        expect(() => build('manifolds', { actions: [{ action: 'update', manifoldId: 2, updates: { dim: 5 } }] }, state)).toThrow(
            /codimension/
        );
        expect(() => build('manifolds', { actions: [{ action: 'update', manifoldId: 2, updates: { placement: 'side' } }] }, state)).toThrow(
            /interior or exterior/
        );
        expect(() => build('manifolds', { actions: [{ action: 'update', manifoldId: 2, updates: { materialId: 9 } }] }, state)).toThrow(
            /not a defined material/
        );

        const removed = build('manifolds', { actions: [{ action: 'remove', manifoldId: 2 }] }, afterUpdate);
        const afterRemove = applySlice(afterUpdate, 'manifolds', removed.after);
        expect(afterRemove.subdomains.some((entry) => entry.dim !== undefined)).toBe(false);
        expect(afterRemove.species[0].subdomains).toEqual([]);
    });

    it('authors supported exports only, normalizes times, and validates targets and formats', () => {
        const added = build('exports', {
            actions: [
                {
                    action: 'add',
                    export: { kind: 'TotalVolume', name: 'inventory', filename: 'total_volume.csv', times: [3, 1, 3] }
                }
            ]
        });
        const state = applySlice(baseState(), 'exports', added.after);
        expect(state.exports[0]).toMatchObject({ kind: 'TotalVolume', filename: 'total_volume.csv', times: [1, 3] });
        expectValid(state);

        const field = build('exports', {
            actions: [{ action: 'add', export: { kind: 'SpeciesExport', speciesId: 1, filename: 'H', format: 'vtx' } }],
            summary: 'Species field'
        });
        expect(applySlice(baseState(), 'exports', field.after).exports[0]).toMatchObject({ kind: 'SpeciesExport', format: 'vtx' });

        expect(() =>
            build('exports', { actions: [{ action: 'add', export: { kind: 'TotalVolume', filename: 'total_volume.h5' } }] })
        ).toThrow(/csv or .txt/);
        expect(() =>
            build('exports', { actions: [{ action: 'add', export: { kind: 'SpeciesExport', speciesId: 1, filename: 'H', format: 'bp' } }] })
        ).toThrow(/vtx, vtkhdf, xdmf, or checkpoint/);
        expect(() =>
            build('exports', { actions: [{ action: 'add', export: { kind: 'SpeciesExport', speciesId: 9, filename: 'H' } }] })
        ).toThrow(/not a defined species/);
        expect(() =>
            build('exports', { actions: [{ action: 'add', export: { kind: 'TotalVolume', filename: 'total_volume.csv', times: [0, 1] } }] })
        ).toThrow(/finite positive/);
        expect(() => build('exports', { actions: [{ action: 'add', export: { kind: 'GasPressure', filename: 'gas.csv' } }] })).toThrow(
            /supported export class/
        );
        expect(() => build('exports', { actions: [{ action: 'update', exportId: 1, updates: { kind: 'SurfaceFlux' } }] }, state)).toThrow(
            /class cannot be changed/
        );

        const removed = build('exports', { actions: [{ action: 'remove', exportId: 1 }] }, state);
        expect(applySlice(state, 'exports', removed.after).exports).toEqual([]);
    });
});
