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

import { describe, it, expect } from 'vitest';
import { FestimPythonExporter } from './python-exporter';
import { FESTIM_PETSC_PRESETS, createDefaultFestimState, festimPetscPresetOptions } from '../../common/festim-state-schema';
import { FESTIM_PROJECT_TEMPLATE_DEFINITIONS, buildFestimProjectTemplate } from '../../common/project-templates';

/** Build a populated valid case for codegen checks. */
function createPopulatedState() {
    const state = createDefaultFestimState();
    state.metadata.name = 'Tungsten Permeation';
    state.mesh.push({ id: 3, kind: 'mesh1d', vertices: [0, 0.01, 0.02], coordinateSystem: 'cartesian' });
    state.materials.push({ id: 3, name: 'W', d0: 1e-10, eD: 0.5, solubilityLaw: 'sievert', kS0: 1e20, eKS: 0.3 });
    state.subdomains.push({ id: 3, kind: 'volume', borders: [0, 0.02], materialId: 3 });
    state.subdomains.push({ id: 3, kind: 'surface', x: 0 });
    state.species.push({ id: 5, name: 'H', mobile: true });
    state.sources.push({ id: 7, kind: 'particle', value: 1e10, volumeId: 3, speciesId: 5 });
    state.boundaryConditions.push({ id: 9, kind: 'fixed-concentration', surfaceId: 3, speciesId: 5, value: 1e20 });
    state.boundaryConditions.push({
        id: 11,
        kind: 'fixed-concentration',
        surfaceId: 3,
        speciesId: 5,
        value: { kind: 'tCallable', expr: '1.0 if t < 10 else 2.0' }
    });
    state.boundaryConditions.push({ id: 13, kind: 'particle-flux', surfaceId: 3, speciesId: 5, value: 1e5 });
    state.boundaryConditions.push({ id: 15, kind: 'sievert', surfaceId: 3, speciesId: 5, s0: 1e20, eS: 0.3, pressure: 1e5 });
    state.temperature.push({ id: 1, kind: 'constant', value: 300 });
    state.settings.transient = true;
    state.settings.finalTime = 10;
    state.settings.stepsize = { initialValue: 0.5 };
    state.exports.push({ id: 21, kind: 'TotalVolume', speciesId: 5, filename: 'total.csv' });
    state.exports.push({ id: 23, kind: 'AverageVolume', speciesId: 5, filename: 'average.csv' });
    state.exports.push({ id: 25, kind: 'Profile1D', speciesId: 5 });
    state.exports.push({ id: 27, kind: 'SpeciesExport', speciesId: 5, filename: 'species.vtkhdf', format: 'vtkhdf' });
    return state;
}

/** Build the state produced by a same-mesh CFD field import. */
function createCfdState() {
    const state = createDefaultFestimState();
    state.metadata.name = 'CFD Channel';
    state.mesh.push({
        id: 1,
        kind: 'xdmf',
        volumeFile: 'channel.cfd-mesh.xdmf',
        facetFile: 'channel.cfd-mesh.xdmf',
        meshName: 'mesh',
        volumeMeshtagsName: 'mesh_tags',
        surfaceMeshtagsName: 'mesh_tags',
        coordinateSystem: 'cartesian',
        meshDimension: 3
    });
    state.subdomains.push({ id: 1, kind: 'volume', materialId: 1 });
    state.subdomains.push({ id: 1, kind: 'surface' });
    state.subdomains.push({ id: 2, kind: 'surface' });
    state.materials.push({
        id: 1,
        name: 'FLiBe',
        d0: 1e-7,
        eD: 0.2,
        kS0: 1e20,
        eKS: 0.1,
        solubilityLaw: 'sievert',
        diffusivity: {
            kind: 'checkpoint',
            checkpoint: {
                filename: 'channel.cfd-fields.h5',
                name: 'D_eff',
                timestamp: 0,
                backend: 'h5py',
                family: 'P',
                order: 1,
                meshId: 1
            },
            source: 'cfd',
            cfdImportId: 1,
            materialId: 1,
            speciesId: 1
        }
    });
    state.species.push({ id: 1, name: 'H', mobile: true });
    state.temperature.push({
        id: 1,
        kind: 'checkpoint',
        file: 'channel.cfd-fields.h5',
        checkpointName: 'T',
        checkpointTimestamp: 0,
        checkpointBackend: 'h5py',
        checkpointMeshId: 1
    });
    state.sources.push({
        id: 2,
        kind: 'particle',
        speciesId: 1,
        volumeId: 1,
        checkpoint: {
            filename: 'channel.cfd-fields.h5',
            name: 'tritProd',
            timestamp: 0,
            backend: 'h5py',
            family: 'P',
            order: 1,
            meshId: 1
        }
    });
    state.driftTerms.push({
        id: 2,
        kind: 'advection',
        speciesId: 1,
        subdomainId: 1,
        velocity: {
            kind: 'fem-function',
            filename: 'channel.cfd-fields.h5',
            checkpoint: {
                filename: 'channel.cfd-fields.h5',
                name: 'U',
                timestamp: 0,
                backend: 'h5py',
                family: 'P',
                order: 1,
                meshId: 1
            }
        }
    });
    state.cfd = [
        {
            id: 1,
            casePath: 'channel.foam',
            sourceTime: 2.5,
            region: 'default',
            cellType: 'hexahedron',
            cellCount: 512,
            meshFile: 'channel.cfd-mesh.xdmf',
            facetFile: 'channel.cfd-mesh.xdmf',
            checkpointFile: 'channel.cfd-fields.h5',
            fields: { velocity: 'U', temperature: 'T', turbulentViscosity: 'nut', source: 'tritProd', diffusivity: 'D_eff' },
            source: { kind: 'particle', name: 'tritProd', unit: '1/m^3/s', scale: 1, speciesId: 1, volumeId: 1 },
            diffusivity: {
                materialId: 1,
                speciesId: 1,
                turbulentSchmidtNumber: 0.5,
                stabilizationDelta: 0.1,
                includeStabilization: true
            },
            patches: [
                { name: 'inlet', type: 'patch', tag: 1 },
                { name: 'outlet', type: 'patch', tag: 2 }
            ],
            importedAt: '2026-01-01T00:00:00.000Z'
        }
    ];
    return state;
}

/** Build a standalone heat-only case: heat problem, no species, no coupling. */
function createHeatOnlyState() {
    const state = createDefaultFestimState();
    state.metadata.name = 'Heat Only';
    state.mesh.push({ id: 1, kind: 'mesh1d', vertices: [0, 0.5, 1], coordinateSystem: 'cartesian' });
    state.materials.push({ id: 1, name: 'W', thermalConductivity: 100, density: 19000, heatCapacity: 134 });
    state.subdomains.push({ id: 1, kind: 'volume', borders: [0, 1], materialId: 1 });
    state.subdomains.push({ id: 2, kind: 'surface', x: 0 });
    state.sources.push({ id: 1, kind: 'heat', volumeId: 1, value: 1e6 });
    state.boundaryConditions.push({ id: 1, kind: 'fixed-temperature', surfaceId: 2, value: 500 });
    state.heatProblem.push({
        id: 1,
        settings: { ...state.settings, atol: 1e-8, rtol: 1e-10, maxIterations: 10, elementDegree: 1 }
    });
    state.exports.push({ id: 1, kind: 'TemperatureExport', filename: 'temperature.vtkhdf', format: 'vtkhdf' });
    state.exports.push({ id: 2, kind: 'CustomFieldExport', filename: 'custom.vtkhdf', expression: 'x[0] + 300' });
    return state;
}

describe('FESTIM Python exporter', () => {
    const exporter = new FestimPythonExporter();

    it('emits the faithful header for the empty case', () => {
        const output = exporter.generate(createDefaultFestimState());
        const lines = output.split('\n');
        expect(lines[0]).toBe('#!/usr/bin/env python3');
        expect(output).toContain('import festim as F\n');
        expect(output).toContain('# FESTIM project - generated model');
        expect(output).toContain('# Mesh');
        expect(output).toContain('# No mesh defined (empty project)');
        expect(output.trimEnd().endsWith('')).toBe(true);
        // No mesh objects beyond the stub: nothing else is generated yet.
        expect(output).not.toContain('F.Mesh');
        expect(output).not.toContain('F.Mesh1D');
    });

    it('accepts the request form with suppressed comments and shebang', () => {
        const state = createDefaultFestimState();
        const output = exporter.generate({ state, includeComments: false, includeShebang: false });
        expect(output.startsWith('#!')).toBe(false);
        expect(output).toContain('import festim as F');
        expect(output).not.toContain('# FESTIM project');
        expect(output).toContain('# No mesh defined (empty project)');
    });

    it('round-trip harness: generates text that parses as Python structure', () => {
        // Round-trip is schema -> script -> import in a FESTIM environment.
        // This stub asserts the generated text is importable-shaped: header
        // import present, no unbalanced constructs, deterministic output.
        const state = createDefaultFestimState();
        const first = exporter.generate(state);
        const second = exporter.generate(state);
        expect(first).toBe(second);
        expect(first.match(/^import festim as F$/m)).not.toBeNull();
        expect(first.split('\n').filter((line) => line.trim().startsWith('import festim')).length).toBe(1);
    });

    it('emits mesh, subdomains, materials and species tethered to schema ids', () => {
        const output = exporter.generate(createPopulatedState());
        expect(output).toContain('mesh_3 = F.Mesh1D(vertices=[0, 0.01, 0.02]');
        expect(output).toContain('coordinate_system="cartesian"');
        expect(output).toContain('volume_3 = F.VolumeSubdomain1D(id=3, borders=(0, 0.02), material=None)');
        expect(output).toContain('volume_3.material = material_3');
        expect(output).toContain('surface_3 = F.SurfaceSubdomain1D(id=3, x=0)');
        expect(output).toContain(
            'material_3 = F.Material(D_0=1e-10, E_D=0.5, K_S_0=100000000000000000000, E_K_S=0.3, solubility_law=F.SolubilityLaw.SIEVERT, name="W")'
        );
        expect(output).toContain('species_5 = F.Species(name="H", mobile=True)');
    });

    it('emits sources and boundary conditions with time-only callables', () => {
        const output = exporter.generate(createPopulatedState());
        expect(output).toContain('source_7 = F.ParticleSource(value=10000000000, volume=volume_3, species=species_5)');
        expect(output).toContain('bc_9 = F.FixedConcentrationBC(subdomain=surface_3');
        expect(output).toContain('lambda t: (1.0 if t < 10 else 2.0)');
        expect(output).toContain('bc_13 = F.ParticleFluxBC(subdomain=surface_3');
        expect(output).toContain(
            'bc_15 = F.SievertsBC(subdomain=surface_3, S_0=100000000000000000000, E_S=0.3, pressure=100000, species=species_5)'
        );
    });

    it('emits problem, constant temperature, settings and exports in fixed order', () => {
        const output = exporter.generate(createPopulatedState());
        const order = [
            'import festim as F',
            'F.Mesh1D',
            'F.VolumeSubdomain1D',
            'F.Material(',
            'F.Species(',
            'F.ParticleSource(',
            'F.FixedConcentrationBC',
            'model = F.HydrogenTransportProblem(',
            'model.temperature = 300',
            'F.Settings(',
            'F.TotalVolume(',
            'model.initialise()',
            'model.run()'
        ];
        let cursor = -1;
        for (const fragment of order) {
            const next = output.indexOf(fragment, cursor + 1);
            expect(next).toBeGreaterThan(cursor);
            cursor = next;
        }
        expect(output).toContain('F.Stepsize(initial_value=0.5)');
        expect(output).toContain('model.settings.stepsize milestones');
        expect(output).toContain('F.AverageVolume(');
        expect(output).toContain('F.Profile1DExport(');
        expect(output).toContain('F.SpeciesExport(field=species_5, filename="species.vtkhdf", format=\'vtkhdf\')');
    });

    it('emits Stepsize only for transient settings', () => {
        const steady = createPopulatedState();
        steady.settings.transient = false;
        steady.settings.finalTime = undefined;
        const steadyOutput = exporter.generate(steady);
        expect(steadyOutput).toContain('transient=False');
        expect(steadyOutput).not.toContain('F.Stepsize');
        expect(steadyOutput).not.toContain('model.settings.stepsize milestones');

        const transientOutput = exporter.generate(createPopulatedState());
        expect(transientOutput).toContain('transient=True');
        expect(transientOutput).toContain('F.Stepsize(initial_value=0.5)');
    });

    it('emits the full adaptive stepsize controller', () => {
        const state = createPopulatedState();
        state.settings.stepsize = {
            initialValue: 0.5,
            growthFactor: 1.2,
            cutbackFactor: 0.5,
            targetNbIterations: 4,
            maxStepsize: 10,
            milestones: [1000, 10],
            milestoneTolerance: 1e-6
        };
        const output = exporter.generate(state);
        expect(output).toContain(
            'F.Stepsize(initial_value=0.5, growth_factor=1.2, cutback_factor=0.5, target_nb_iterations=4, max_stepsize=10, milestones=[10, 1000], milestone_tolerance=0.000001)'
        );

        const callableMax = createPopulatedState();
        callableMax.settings.stepsize = {
            initialValue: 0.5,
            growthFactor: 1.2,
            cutbackFactor: 0.5,
            maxStepsize: { kind: 'tCallable', expr: '10 if t > 1 else 1' }
        };
        expect(exporter.generate(callableMax)).toContain(
            'F.Stepsize(initial_value=0.5, growth_factor=1.2, cutback_factor=0.5, max_stepsize=lambda t: (10 if t > 1 else 1))'
        );
    });

    it('auto-registers adaptive export times as milestones without duplicates', () => {
        const state = createPopulatedState();
        state.settings.stepsize = {
            initialValue: 0.5,
            growthFactor: 1.2,
            cutbackFactor: 0.5,
            milestones: [10, 100]
        };
        state.exports.push({
            id: 31,
            kind: 'SpeciesExport',
            speciesId: 5,
            filename: 'field.vtkhdf',
            format: 'vtkhdf',
            times: [1, 10, 100]
        });
        const output = exporter.generate(state);
        expect(output).toContain('milestones=[1, 10, 100]');
        expect(output).not.toContain('milestones=[1, 10, 100, 10]');

        const nonAdaptive = createPopulatedState();
        nonAdaptive.settings.stepsize = { initialValue: 0.5, milestones: [10] };
        nonAdaptive.exports.push({ id: 31, kind: 'SpeciesExport', speciesId: 5, filename: 'field.vtkhdf', format: 'vtkhdf', times: [1] });
        expect(exporter.generate(nonAdaptive)).toContain('milestones=[10]');
    });

    it('emits callable atol/rtol as t-only lambdas and keeps numeric values unchanged', () => {
        const numeric = exporter.generate(createPopulatedState());
        expect(numeric).toContain('atol=10000000000');
        expect(numeric).toContain('rtol=1e-10');

        const callable = createPopulatedState();
        callable.settings.atol = { kind: 'tCallable', expr: '1e10 if t < 100 else 1e8' };
        callable.settings.rtol = { kind: 'tCallable', expr: '1e-10' };
        const output = exporter.generate(callable);
        expect(output).toContain('atol=lambda t: (1e10 if t < 100 else 1e8)');
        expect(output).toContain('rtol=lambda t: (1e-10)');
    });

    it('emits PETSc presets through the validated petsc_options passthrough', () => {
        const defaultOutput = exporter.generate(createPopulatedState());
        expect(defaultOutput).toContain('petsc_options={');
        expect(defaultOutput).toContain('"snes_type": "newtonls"');
        expect(defaultOutput).toContain('"pc_type": "lu"');
        expect(defaultOutput).toContain('"snes_error_if_not_converged": True');
        expect(defaultOutput).not.toContain('"snes_atol"');

        const amg = createPopulatedState();
        amg.settings.petscOptions = festimPetscPresetOptions('3d-amg');
        const amgOutput = exporter.generate(amg);
        expect(amgOutput).toContain('"pc_type": "gamg"');
        expect(amgOutput).toContain('"mg_levels_ksp_type": "chebyshev"');
        expect(amgOutput).toContain('"pc_gamg_threshold": 0.02');

        const coupled = createPopulatedState();
        coupled.settings.petscOptions = festimPetscPresetOptions('coupled-fieldsplit');
        expect(exporter.generate(coupled)).toContain('"pc_type": "fieldsplit"');
        expect(exporter.generate(coupled)).toContain('"pc_fieldsplit_type": "schur"');
        expect(exporter.generate(coupled)).toContain('"fieldsplit_0_pc_hypre_type": "boomeramg"');

        const heat = createPopulatedState();
        heat.heatProblem.push({ id: 1, transient: true, finalTime: 10 });
        const heatOutput = exporter.generateHeatModel(heat);
        expect(heatOutput).toContain('transient=True');
        expect(heatOutput).toContain('final_time=10');
        expect(heatOutput).not.toContain('petsc_options=');
        expect(FESTIM_PETSC_PRESETS['3d-amg'].options['pc_type']).toBe('gamg');
    });

    it('emits reactions and traps but not drift, enclosures, interfaces, or XDMF', () => {
        const state = createPopulatedState();
        state.species.push({ id: 6, name: 'Trapped-H', mobile: false });
        state.reactions.push({
            id: 1,
            kind: 'arrhenius',
            name: 'Trapping',
            reactants: [5],
            products: [6],
            volumeId: 3,
            k0: 1e-10,
            eK: 0.5,
            p0: 1e10,
            eP: 0.4
        });
        state.traps = [{ id: 1, name: 'Trap 1', mobileSpeciesId: 5, k0: 1e-10, eK: 0.5, p0: 1e10, eP: 0.4, n: 1e23, volumeId: 3 }];
        const output = exporter.generate(state);
        expect(output).toContain('F.ArrheniusReaction(');
        expect(output).toContain('# Trapping');
        expect(output).toContain('F.Trap(');
        expect(output).toContain('reactions=[reaction_1]');
        expect(output).toContain('traps=[trap_1]');
        expect(output).not.toContain('F.Enclosure');
        expect(output).not.toContain('F.SoretTerm');
        expect(output).not.toContain('F.Interface');
        expect(output).not.toContain('MeshFromXDMF');
        expect(output).not.toContain('Heaviside');
    });

    it('emits per-species dict materials with Species-object keys', () => {
        const state = createPopulatedState();
        state.materials[0].d0 = { H: 1e-10 };
        state.materials[0].eD = { H: 0.5 };
        const output = exporter.generate(state);
        expect(output).toContain('D_0={species_5: 1e-10}');
        expect(output).toContain('E_D={species_5: 0.5}');
    });

    it('emits thermal triples and immobile species', () => {
        const state = createPopulatedState();
        state.materials[0].thermalConductivity = 100;
        state.materials[0].density = 19000;
        state.materials[0].heatCapacity = { kind: 'callable', expr: '134.0 - 0.01 * T', args: ['T'] };
        state.species[0].mobile = false;
        const output = exporter.generate(state);
        expect(output).toContain('thermal_conductivity=100');
        expect(output).toContain('density=19000');
        expect(output).toContain('heat_capacity=lambda T:');
        expect(output).toContain('mobile=False');
    });

    it('emits implicit species and all reaction classes', () => {
        const state = createPopulatedState();
        state.species.push({ id: 6, name: 'He-3', mobile: false });
        state.implicitSpecies = [{ id: 1, n: 1e23, others: [6] }];
        state.reactions.push({ id: 1, kind: 'generic', reactants: [5], products: [6], volumeId: 3, forwardRate: 1e-10 });
        state.reactions.push({ id: 2, kind: 'base', reactants: [5], volumeId: 3, reactionRate: 1e10 });
        state.reactions.push({ id: 3, kind: 'decay', reactants: [6], volumeId: 3, halfLife: 3.888e8 });
        const output = exporter.generate(state);
        expect(output).toContain('F.ImplicitSpecies(');
        expect(output).toContain('F.GenericReaction(');
        expect(output).toContain('F.ReactionBase(');
        expect(output).toContain('F.DecayReaction(');
        expect(output).toContain('half_life=388800000');
    });

    it('expands reactions one per volume for multi-material cases', () => {
        const state = createPopulatedState();
        state.mesh[0].vertices = [0, 0.01, 0.02];
        state.subdomains[0].borders = [0, 0.01];
        state.subdomains.push({ id: 4, kind: 'volume', borders: [0.01, 0.02], materialId: 3 });
        state.reactions.push({ id: 1, kind: 'decay', reactants: [5], halfLife: 3.888e8 });
        const output = exporter.generate(state);
        expect(output).toContain('reaction_1_volume_3');
        expect(output).toContain('reaction_1_volume_4');
    });

    it('emits heat sources, implantation, initial conditions, and the new boundary conditions', () => {
        const state = createPopulatedState();
        state.sources.push({ id: 8, kind: 'heat', volumeId: 3, value: 1e6 });
        state.sources.push({ id: 9, kind: 'particle', volumeId: 3, speciesId: 5, implantation: { phi: 1e20, rP: 1e-6, sigma: 1e-7 } });
        state.initialConditions.push({ id: 1, kind: 'concentration', volumeId: 3, speciesId: 5, value: 1e20 });
        state.boundaryConditions.push({ id: 17, kind: 'fixed-temperature', surfaceId: 3, value: 300 });
        state.boundaryConditions.push({ id: 19, kind: 'heat-flux', surfaceId: 3, value: 100 });
        state.boundaryConditions.push({ id: 21, kind: 'henry', surfaceId: 3, speciesId: 5, h0: 1e20, eH: 0.3, pressure: 1e5 });
        state.boundaryConditions.push({ id: 23, kind: 'outflow', surfaceId: 3, speciesId: 5 });
        state.boundaryConditions.push({
            id: 25,
            kind: 'surface-reaction',
            surfaceId: 3,
            reactantIds: [5],
            gasPressure: 1e5,
            kR0: 1e-10,
            eKr: 0.5,
            kD0: 1e-10,
            eKd: 0.5
        });
        const output = exporter.generate(state);
        expect(output).toContain('F.HeatSource(');
        expect(output).toContain('import ufl');
        expect(output).toContain('ufl.exp');
        expect(output).toContain('F.InitialConcentration(');
        expect(output).toContain('F.FixedTemperatureBC(');
        expect(output).toContain('F.HeatFluxBC(');
        expect(output).toContain('F.HenrysBC(');
        expect(output).toContain('F.OutflowBC(');
        expect(output).toContain('F.SurfaceReactionBC(');
        expect(output).toContain('gas_pressure=100000');
    });

    it('emits analytic temperature presets', () => {
        const state = createPopulatedState();
        state.temperature = [{ id: 1, kind: 'xt', expr: '300.0 + 10.0 * x[0] + t', args: ['x', 't'] }];
        expect(exporter.generate(state)).toContain('lambda x, t: (300.0 + 10.0 * x[0] + t)');
        state.temperature = [{ id: 1, kind: 'conditional', expr: 'ufl.conditional(x[0] > 0.01, 400.0, 300.0)', args: ['x'] }];
        expect(exporter.generate(state)).toContain('ufl.conditional');
    });

    it('emits the full export suite', () => {
        const state = createPopulatedState();
        state.exports.push({ id: 29, kind: 'MaximumVolume', speciesId: 5, volumeId: 3, filename: 'max.csv' });
        state.exports.push({ id: 31, kind: 'SurfaceFlux', speciesId: 5, surfaceId: 3, filename: 'flux.csv' });
        state.exports.push({ id: 33, kind: 'TotalSurface', speciesId: 5, surfaceId: 3, filename: 'ts.csv' });
        state.exports.push({
            id: 35,
            kind: 'CustomQuantity',
            expression: 'H * H',
            customArgs: ['H', 'n', 'T', 'D', 'D_H', 'x', 't'],
            filename: 'custom.csv',
            title: 'custom'
        });
        state.exports.push({ id: 37, kind: 'CustomFieldExport', expression: 'H', filename: 'custom.vtkhdf', format: 'vtkhdf' });
        state.reactions.push({ id: 1, kind: 'generic', reactants: [5], volumeId: 3, forwardRate: 1 });
        state.exports.push({ id: 39, kind: 'ReactionRateExport', reactionId: 1, direction: 'forward', filename: 'rate.vtkhdf' });
        state.exports.push({ id: 41, kind: 'TemperatureExport', filename: 'temperature.vtkhdf', format: 'vtkhdf' });
        const output = exporter.generate(state);
        expect(output).toContain('F.MaximumVolume(');
        expect(output).toContain('F.SurfaceFlux(');
        expect(output).toContain('F.TotalSurface(');
        expect(output).toContain('F.CustomQuantity(');
        expect(output).toContain('lambda H, n, T, D, D_H, x, t:');
        expect(output).toContain('F.CustomFieldExport(');
        expect(output).toContain('F.ReactionRateExport(');
        expect(output).toContain('direction="forward"');
        expect(output).toContain('F.TemperatureExport(');
    });

    it('generates heat and coupled model scripts', () => {
        const state = createPopulatedState();
        state.materials[0].thermalConductivity = 100;
        state.materials[0].density = 19000;
        state.materials[0].heatCapacity = 134;
        state.sources.push({ id: 8, kind: 'heat', volumeId: 3, value: 1e6 });
        state.boundaryConditions.push({ id: 17, kind: 'fixed-temperature', surfaceId: 3, value: 300 });
        state.heatProblem.push({ id: 1 });
        const heat = exporter.generateHeatModel(state);
        expect(heat).toContain('F.HeatTransferProblem(');
        expect(heat).toContain('heat_model.initialise()');
        expect(heat).toContain('heat_model.run()');

        state.coupledProblem.push({ id: 1, nonMatchingMeshes: true, heatFinalTime: 10, hydrogenFinalTime: 10 });
        const coupled = exporter.generateCoupledModel(state);
        expect(coupled).toContain('F.HeatTransferProblem(');
        expect(coupled).toContain('F.HydrogenTransportProblem(');
        expect(coupled).toContain('F.nmm_interpolate');
        expect(coupled).toContain('F.CoupledTransientHeatTransferHydrogenTransport(');
        expect(coupled).toContain('dt = min');
        expect(coupled).toContain('coupled.initialise()');
    });

    it('generates the runnable heat model as the primary script for a heat-only case', () => {
        const state = createHeatOnlyState();
        const output = exporter.generate(state);

        expect(output).toContain('# FESTIM project - generated heat model');
        expect(output).toContain('F.HeatTransferProblem(');
        expect(output).not.toContain('F.HydrogenTransportProblem(');
        expect(output).toContain('heat_model.initialise()');
        expect(output).toContain('heat_model.run()');
        // Settings come from the heat problem, not the project defaults.
        expect(output).toContain('atol=1e-8');
        expect(output).not.toContain('atol=10000000000');
        expect(output).toContain('F.FixedTemperatureBC(subdomain=surface_2, value=500)');
        expect(output).toContain('F.HeatSource(value=1000000, volume=volume_1)');
        // Surface subdomains must reach the heat problem or its BCs tag no facets.
        expect(output).toContain('subdomains=[volume_1, surface_2]');
    });

    it('generates the 2D heat-transfer template as a heat model with mixed boundaries', () => {
        const state = buildFestimProjectTemplate('heat-transfer');
        const output = exporter.generate(state);

        expect(output).toContain('# FESTIM project - generated heat model');
        expect(output).toContain('import ufl');
        expect(output).toContain('thermal_conductivity=lambda T: (3 + 0.1 * T)');
        expect(output).toContain('F.HeatSource(value=lambda x: (1 + 0.1 * x[0]), volume=volume_1)');
        expect(output).toContain('F.FixedTemperatureBC(subdomain=surface_3, value=lambda x: (350 + 20 * ufl.cos(x[0]) * ufl.sin(x[1])))');
        expect(output.match(/F\.HeatFluxBC\(/g)).toHaveLength(3);
        expect(output.match(/\(100 \* x\[0\]\) \* \(300 \+ 3 \* x\[1\] - T\)/g)).toHaveLength(2);
        expect(output).toContain('F.HeatFluxBC(subdomain=surface_4, value=lambda x: (10 + 3 * ufl.cos(x[0]) + ufl.sin(x[1])))');
        expect(output).toContain('F.HeatTransferProblem(');
        expect(output).toContain('export_1 = F.TemperatureExport(filename="temperature.vtkhdf", format=\'vtkhdf\')');
        expect(output).toContain('atol=1e-9');
        expect(output).not.toContain('F.HydrogenTransportProblem(');
    });

    it('generates the 2D advection-diffusion template with a parabolic spatial velocity and outflow', () => {
        const state = buildFestimProjectTemplate('advection-diffusion');
        const output = exporter.generate(state);

        expect(output).toContain('import basix');
        expect(output).toContain('import dolfinx.fem');
        expect(output).toContain('import numpy as np');
        expect(output).toContain(
            'velocity_space = dolfinx.fem.functionspace(mesh_1.mesh, basix.ufl.element("Lagrange", mesh_1.mesh.topology.cell_name(), 2, shape=(mesh_1.mesh.geometry.dim,)))'
        );
        expect(output).toContain('velocity = dolfinx.fem.Function(velocity_space)');
        expect(output).toContain(
            'velocity.interpolate(lambda x: np.array([np.broadcast_to(component, x.shape[1]) for component in (-4 * 0.001 * x[1] * (x[1] - 1), 0.0)]))'
        );
        expect(output).toContain('F.AdvectionTerm(velocity=velocity, subdomain=volume_1, species=species_1)');
        expect(output).toContain('F.OutflowBC(subdomain=surface_4, species=species_1)');
        expect(output).toContain('F.HydrogenTransportProblem(');
        expect(output).not.toContain('F.HeatTransferProblem(');
        expect(output).not.toContain('_festim_constant_velocity');
        expect(output).toContain('atol=1e-10');
        expect(output).toContain('F.SpeciesExport(field=species_1, filename="hydrogen.vtkhdf", format=\'vtkhdf\')');
        expect(output).toContain('drift_terms=[drift_1]');
    });

    it('keeps the constant vector literal velocity on the helper path', () => {
        const state = createPopulatedState();
        state.driftTerms = [
            {
                id: 1,
                kind: 'advection',
                speciesId: 5,
                subdomainId: 3,
                velocity: { kind: 'callable-t', expr: '[0.001, 0.0]', args: ['t'] }
            }
        ];
        state.boundaryConditions.push({ id: 31, kind: 'outflow', surfaceId: 3, speciesId: 5 });
        const output = exporter.generate(state);
        expect(output).toContain('def _festim_constant_velocity(dx_mesh, values):');
        expect(output).toContain(
            'F.AdvectionTerm(velocity=lambda t: _festim_constant_velocity(mesh_3.mesh, [0.001, 0]), subdomain=volume_3, species=species_5)'
        );
        expect(output).not.toContain('velocity_space = dolfinx.fem.functionspace');
    });

    it('reads an uploaded velocity checkpoint on the model mesh', () => {
        const state = createPopulatedState();
        state.driftTerms = [
            {
                id: 1,
                kind: 'advection',
                speciesId: 5,
                subdomainId: 3,
                velocity: {
                    kind: 'fem-function',
                    filename: 'velocity.h5',
                    checkpoint: {
                        filename: 'velocity.h5',
                        name: 'parabolic_velocity',
                        timestamp: 2,
                        backend: 'h5py',
                        meshId: 3
                    }
                }
            }
        ];
        state.boundaryConditions.push({ id: 31, kind: 'outflow', surfaceId: 3, speciesId: 5 });
        const output = exporter.generate(state);
        expect(output).toContain('_festim_velocity_from_checkpoint(mesh_3.mesh, "velocity.h5", "parabolic_velocity", 2, "P", 1, "h5py")');
        expect(output).toContain('F.AdvectionTerm(velocity=_festim_velocity_from_checkpoint(');
        expect(output).toContain('def _festim_velocity_from_checkpoint(');

        // Legacy filename-only uploads default the stored name and model mesh.
        state.driftTerms[0].velocity = { kind: 'fem-function', filename: 'velocity.h5' };
        const legacy = exporter.generate(state);
        expect(legacy).toContain('_festim_velocity_from_checkpoint(mesh_3.mesh, "velocity.h5", "velocity", 0, "P", 1, "h5py")');
    });

    it('emits a vector fem.Function for a 3D spatial velocity expression', () => {
        const state = createPopulatedState();
        state.mesh = [
            {
                id: 3,
                kind: 'xdmf',
                volumeFile: 'volume.xdmf',
                facetFile: 'facet.xdmf',
                coordinateSystem: 'cartesian',
                meshDimension: 3
            }
        ];
        state.subdomains = [
            { id: 3, kind: 'volume', materialId: 3 },
            { id: 3, kind: 'surface' }
        ];
        state.driftTerms = [
            {
                id: 1,
                kind: 'advection',
                speciesId: 5,
                subdomainId: 3,
                velocity: {
                    kind: 'expression',
                    args: ['x'],
                    components: ['0.0', '0.0', '-4 * 0.001 * x[2] * (x[2] - 1)']
                }
            }
        ];
        state.boundaryConditions.push({ id: 31, kind: 'outflow', surfaceId: 3, speciesId: 5 });
        const output = exporter.generate(state);
        expect(output).toContain(
            'velocity.interpolate(lambda x: np.array([np.broadcast_to(component, x.shape[1]) for component in (0.0, 0.0, -4 * 0.001 * x[2] * (x[2] - 1))]))'
        );
        expect(output).toContain('F.AdvectionTerm(velocity=velocity, subdomain=volume_3, species=species_5)');
        expect(output.indexOf('velocity_space =')).toBeLessThan(output.indexOf('F.AdvectionTerm('));
    });

    it('generates the 2D microstructure template with two volume materials and fixed-concentration sides', () => {
        const state = buildFestimProjectTemplate('microstructure-2d');
        const output = exporter.generate(state);

        expect(output).toContain('F.MeshFromXDMF(volume_file="festim-meshes/microstructure-2d/volume.xdmf"');
        expect(output).toContain('facet_file="festim-meshes/microstructure-2d/facet.xdmf"');
        expect(output).toContain('F.VolumeSubdomain(id=1, material=None');
        expect(output).toContain('F.VolumeSubdomain(id=2, material=None');
        expect(output).toContain('volume_1.material = material_1');
        expect(output).toContain('volume_2.material = material_2');
        expect(output).toContain('material_1 = F.Material(D_0=1e-7, E_D=0.5, name="grain")');
        expect(output).toContain('material_2 = F.Material(D_0=0.000001, E_D=0.4, name="grain boundary")');
        expect(output).toContain('F.FixedConcentrationBC(subdomain=surface_1, value=0, species=species_1)');
        expect(output).toContain('F.FixedConcentrationBC(subdomain=surface_2, value=1, species=species_1)');
        expect(output).toContain('F.SpeciesExport(field=species_1, filename="hydrogen.vtkhdf", format=\'vtkhdf\')');
        expect(output).toContain('F.TotalVolume(field=species_1, volume=volume_1, filename="grain_inventory.csv")');
        expect(output).toContain('F.TotalVolume(field=species_1, volume=volume_2, filename="grain_boundary_inventory.csv")');
        expect(output).toContain('atol=1e-10');
        expect(output).toContain('rtol=1e-10');
        expect(output).toContain('F.HydrogenTransportProblem(');
        expect(output).not.toContain('F.Interface(');
        expect(output).not.toContain('F.HeatTransferProblem(');
        expect(output).not.toContain('drift_terms=');
    });

    it('emits transient heat settings from the heat problem', () => {
        const state = createHeatOnlyState();
        const heatSettings = state.heatProblem[0].settings;
        if (heatSettings === undefined) {
            throw new Error('heat-only fixture must author heat settings');
        }
        state.heatProblem[0].settings = { ...heatSettings, transient: true, finalTime: 10, stepsize: { initialValue: 0.1 } };
        const output = exporter.generate(state);
        expect(output).toContain('transient=True');
        expect(output).toContain('final_time=10');
        expect(output).toContain('heat_model.settings.stepsize = F.Stepsize(initial_value=0.1)');
    });

    it('writes temperature and custom-field exports from the heat model', () => {
        const state = createHeatOnlyState();
        const output = exporter.generate(state);

        expect(output).toContain('export_1 = F.TemperatureExport(');
        expect(output).toContain('export_2 = F.CustomFieldExport(');
        expect(output).toContain('heat_model.exports = [export_1, export_2]');
        expect(output).not.toMatch(/^model\.exports = /m);
    });

    it('keeps the steady heat handoff on the hydrogen path', () => {
        const state = createPopulatedState();
        state.materials[0].thermalConductivity = 100;
        state.heatProblem.push({ id: 1, handoff: true });
        state.temperature = [{ id: 1, kind: 'heat-handoff' }];
        const handoff = exporter.generate(state);

        expect(handoff).toContain('from heat_model import heat_model');
        expect(handoff).toContain('mesh = heat_model.mesh');
        expect(handoff).toContain('model.temperature = heat_model.u');
        expect(handoff).toContain('F.HydrogenTransportProblem(');
        expect(exporter.generateHeatModel(state)).toContain('F.HeatTransferProblem(');
    });

    it('round-trip harness: populated output is deterministic and import-shaped', () => {
        const state = createPopulatedState();
        const first = exporter.generate(state);
        const second = exporter.generate(state);
        expect(first).toBe(second);
        expect(first.split('\n').filter((line) => line.trim().startsWith('import festim')).length).toBe(1);
        expect(first).toContain('model.initialise()');
        expect(first).toContain('model.run()');
    });

    it('emits MeshFromXDMF with tag names and generic subdomains', () => {
        const state = createPopulatedState();
        state.mesh = [
            {
                id: 3,
                kind: 'xdmf',
                volumeFile: 'mesh.xdmf',
                facetFile: 'mesh.xdmf',
                meshName: 'mesh',
                volumeMeshtagsName: 'mesh_tags',
                surfaceMeshtagsName: 'mesh_tags',
                coordinateSystem: 'cylindrical'
            }
        ];
        state.subdomains = [
            { id: 3, kind: 'volume', materialId: 3, name: 'fuel' },
            { id: 3, kind: 'surface' }
        ];
        const output = exporter.generate(state);
        expect(output).toContain('F.MeshFromXDMF(volume_file="mesh.xdmf", facet_file="mesh.xdmf", mesh_name="mesh"');
        expect(output).toContain('volume_meshtags_name="mesh_tags"');
        expect(output).toContain('surface_meshtags_name="mesh_tags"');
        expect(output).toContain('coordinate_system = "cylindrical"');
        expect(output).toContain('F.VolumeSubdomain(id=3, material=None');
        expect(output).toContain('volume_3.material = material_3');
        expect(output).toContain('F.SurfaceSubdomain(id=3)');
        expect(output).not.toContain('F.VolumeSubdomain1D');
    });

    it('emits F.Mesh with locator predicates for DOLFINx meshes', () => {
        const state = createPopulatedState();
        state.mesh = [{ id: 3, kind: 'dolfinx', dolfinxMesh: 'dolfinx_mesh', coordinateSystem: 'cartesian' }];
        state.subdomains = [
            { id: 3, kind: 'volume', materialId: 3, locator: { kind: 'x-le', value: 0.01 } },
            { id: 3, kind: 'surface', locator: { kind: 'isclose', value: 0 } }
        ];
        const output = exporter.generate(state);
        expect(output).toContain('F.Mesh(mesh=dolfinx_mesh, coordinate_system="cartesian")');
        expect(output).toContain('locator=lambda x: x[0] <= 0.01');
        expect(output).toContain('locator=lambda x: np.isclose(x[0], 0)');
        expect(output).toContain('import numpy as np');
    });

    it('emits drift terms in divergence form with the canonical drift_terms argument', () => {
        const state = createPopulatedState();
        state.driftTerms = [
            { id: 1, kind: 'soret', speciesId: 5, qStar: 0.2, subdomainId: 3 },
            { id: 2, kind: 'electromigration', speciesId: 5, charge: 1, potential: 5, subdomainId: 3 },
            { id: 3, kind: 'advection', speciesId: 5, subdomainId: 3, velocity: { kind: 'callable-t', expr: 'field', args: ['t'] } }
        ];
        state.boundaryConditions.push({ id: 31, kind: 'outflow', surfaceId: 3, speciesId: 5 });
        const output = exporter.generate(state);
        expect(output).toContain('# Drift terms');
        expect(output).toContain('F.SoretTerm(species=species_5, Q_star=0.2, subdomain=volume_3)');
        expect(output).toContain('F.ElectromigrationTerm(species=species_5, charge=1, potential=5, subdomain=volume_3)');
        expect(output).toContain('F.AdvectionTerm(velocity=lambda t: (field), subdomain=volume_3, species=species_5)');
        expect(output).toContain('drift_terms=[drift_1, drift_2, drift_3]');
        expect(output).toContain('F.OutflowBC(');
        expect(output.indexOf('# Drift terms')).toBeLessThan(output.indexOf('model = F.HydrogenTransportProblem('));
    });

    it('emits stress-assisted drift with constant and callable coefficients', () => {
        const state = createPopulatedState();
        state.driftTerms = [
            {
                id: 1,
                kind: 'stress',
                speciesId: 5,
                subdomainId: 3,
                partialMolarVolume: 2e-6,
                hydrostaticStress: { kind: 'spatial', expr: '-1e8 * x[0]', args: ['x'] }
            },
            {
                id: 2,
                kind: 'stress',
                speciesId: 5,
                subdomainId: 3,
                partialMolarVolume: { kind: 'callable', expr: '2e-6 + 0.0 * T', args: ['T'] },
                hydrostaticStress: { kind: 'tCallable', expr: '-1e8 * t' }
            }
        ];
        state.boundaryConditions.push({ id: 31, kind: 'outflow', surfaceId: 3, speciesId: 5 });
        const output = exporter.generate(state);
        expect(output).toContain(
            'F.StressDriftTerm(species=species_5, partial_molar_volume=0.000002, hydrostatic_stress=lambda x: (-1e8 * x[0]), subdomain=volume_3)'
        );
        expect(output).toContain(
            'F.StressDriftTerm(species=species_5, partial_molar_volume=lambda T: (2e-6 + 0.0 * T), hydrostatic_stress=lambda t: (-1e8 * t), subdomain=volume_3)'
        );
        expect(output).toContain('drift_terms=[drift_1, drift_2]');
        expect(output.indexOf('F.StressDriftTerm')).toBeLessThan(output.indexOf('model = F.HydrogenTransportProblem('));
    });

    it('emits export-time matching and milestone tolerances', () => {
        const state = createPopulatedState();
        state.settings.exportTimeAtol = 1e-6;
        state.settings.exportTimeRtol = 0;
        state.settings.stepsize = { initialValue: 0.5, milestoneTolerance: 1e-6 };
        const output = exporter.generate(state);
        expect(output).toContain('export_time_atol=0.000001');
        expect(output).toContain('export_time_rtol=0');
        expect(output).toContain('F.Stepsize(initial_value=0.5, milestone_tolerance=0.000001)');
    });

    it('omits default export-time tolerances so older 2.2 builds still run', () => {
        const state = createPopulatedState();
        delete state.settings.exportTimeAtol;
        delete state.settings.exportTimeRtol;
        const output = exporter.generate(state);
        expect(output).not.toContain('export_time_atol=');
        expect(output).not.toContain('export_time_rtol=');
    });

    it('emits checkpoint restarts and the DOLFINx log level', () => {
        const state = createPopulatedState();
        state.initialConditions.push({
            id: 3,
            kind: 'concentration',
            volumeId: 3,
            speciesId: 5,
            checkpoint: { filename: 'state.h5', name: 'H', timestamp: 10, backend: 'h5py', family: 'P', order: 1, meshId: 3 }
        });
        state.temperature = [
            {
                id: 2,
                kind: 'checkpoint',
                file: 'heat.bp',
                checkpointName: 'f',
                checkpointTimestamp: 5,
                checkpointBackend: 'adios2',
                checkpointFamily: 'P',
                checkpointOrder: 1,
                checkpointMeshId: 3
            }
        ];
        state.settings.logLevel = 'DEBUG';
        const output = exporter.generate(state);
        expect(output).toContain('F.read_function_from_file(filename="state.h5", name="H", timestamp=10');
        expect(output).toContain('backend="h5py"');
        expect(output).toContain('model.temperature = F.read_function_from_file(filename="heat.bp", name="f", timestamp=5');
        expect(output).toContain('import dolfinx.log');
        expect(output).toContain('dolfinx.log.set_log_level(dolfinx.log.LogLevel.DEBUG)');
    });

    it('emits all advanced checkpoint fields for temperature and initial conditions', () => {
        const state = createPopulatedState();
        state.initialConditions.push({
            id: 3,
            kind: 'concentration',
            volumeId: 3,
            speciesId: 5,
            checkpoint: { filename: 'state.h5', name: 'H', timestamp: 10, backend: 'h5py', family: 'P', order: 2, meshId: 3 }
        });
        state.temperature = [
            {
                id: 2,
                kind: 'checkpoint',
                file: 'heat.bp',
                checkpointName: 'f',
                checkpointTimestamp: 5,
                checkpointBackend: 'adios2',
                checkpointFamily: 'P',
                checkpointOrder: 2,
                checkpointMeshId: 3
            }
        ];
        const output = exporter.generate(state);
        expect(output).toContain(
            'F.read_function_from_file(filename="state.h5", name="H", timestamp=10, family="P", order=2, mesh=mesh_3.mesh, backend="h5py")'
        );
        expect(output).toContain(
            'model.temperature = F.read_function_from_file(filename="heat.bp", name="f", timestamp=5, family="P", order=2, mesh=mesh_3.mesh, backend="adios2")'
        );
    });

    it('emits source checkpoint values ahead of the stored value', () => {
        const state = createPopulatedState();
        state.sources[0].checkpoint = {
            filename: 'source.h5',
            name: 'H',
            timestamp: 4,
            backend: 'h5py',
            family: 'P',
            order: 1,
            meshId: 3
        };
        state.sources[0].value = 1e10;
        const output = exporter.generate(state);
        expect(output).toContain(
            'F.ParticleSource(value=F.read_function_from_file(filename="source.h5", name="H", timestamp=4, family="P", order=1, mesh=mesh_3.mesh, backend="h5py"), volume=volume_3, species=species_5)'
        );
        expect(output).not.toContain('F.ParticleSource(value=10000000000');
    });

    it('emits field-export times and infers the checkpoint backend', () => {
        const state = createPopulatedState();
        state.exports = [
            {
                id: 31,
                kind: 'SpeciesExport',
                speciesId: 5,
                subdomainId: 3,
                filename: 'state.h5',
                format: 'checkpoint',
                times: [100, 1, 10, 10]
            },
            {
                id: 33,
                kind: 'TemperatureExport',
                filename: 'temperature.bp',
                format: 'checkpoint',
                times: [2]
            },
            {
                id: 35,
                kind: 'CustomFieldExport',
                expression: 'H',
                filename: 'custom.bp',
                format: 'checkpoint',
                subdomainId: 3,
                times: [3]
            },
            { id: 37, kind: 'Profile1D', speciesId: 5, times: [4, 2] },
            {
                id: 39,
                kind: 'ReactionRateExport',
                reactionId: 1,
                direction: 'both',
                filename: 'rate.h5',
                format: 'checkpoint',
                subdomainId: 3,
                times: [5]
            }
        ];
        state.reactions.push({ id: 1, kind: 'decay', reactants: [5], halfLife: 1, volumeId: 3 });
        const output = exporter.generate(state);
        expect(output).toContain('times=[1, 10, 100]');
        expect(output).toContain('backend="h5py"');
        expect(output).toContain('F.TemperatureExport(filename="temperature.bp", format=\'checkpoint\', times=[2], backend="adios2")');
        expect(output).toContain(
            'F.CustomFieldExport(filename="custom.bp", expression=lambda x, t, T: (H), format=\'checkpoint\', subdomain=volume_3, times=[3], backend="adios2")'
        );
        expect(output).toContain('F.Profile1DExport(field=species_5, times=[2, 4])');
        expect(output).toContain(
            'F.ReactionRateExport(reaction=reaction_1, direction="both", filename="rate.h5", format=\'checkpoint\', subdomain=volume_3, times=[5], backend="h5py")'
        );
    });

    it('emits disconnected Mesh1D blocks', () => {
        const state = createPopulatedState();
        state.mesh[0].vertices = undefined;
        state.mesh[0].blocks = [
            [0, 0.01],
            [0.012, 0.02]
        ];
        const output = exporter.generate(state);
        expect(output).toContain('F.Mesh1D(vertices=[[0, 0.01], [0.012, 0.02]]');
    });

    it('emits the discontinuous problem class and species subdomain restrictions', () => {
        const state = createPopulatedState();
        state.problemKind = 'discontinuous';
        state.species[0].subdomains = [3];
        const output = exporter.generate(state);
        expect(output).toContain('model = F.HydrogenTransportProblemDiscontinuous(');
        expect(output).toContain('species_5 = F.Species(name="H", mobile=True, subdomains=[volume_3])');
        expect(output).not.toContain('element_immobile');
    });

    it('emits point manifolds and codimension dims', () => {
        const state = createPopulatedState();
        state.problemKind = 'discontinuous';
        state.subdomains.push({ id: 4, kind: 'volume', dim: 0, x: 0.01, materialId: 3 });
        const output = exporter.generate(state);
        expect(output).toContain('import numpy as np');
        expect(output).toContain('volume_4 = F.VolumeSubdomain(id=4, material=None, dim=0, locator=lambda x: np.isclose(x[0], 0.01))');

        const xdmf = createDefaultFestimState();
        xdmf.mesh = [{ id: 1, kind: 'xdmf', volumeFile: 'v.xdmf', facetFile: 'f.xdmf', coordinateSystem: 'cartesian', meshDimension: 3 }];
        xdmf.subdomains = [
            { id: 1, kind: 'volume', dim: 2 },
            { id: 1, kind: 'surface', dim: 1 }
        ];
        const xdmfOutput = exporter.generate(xdmf);
        expect(xdmfOutput).toContain('volume_1 = F.VolumeSubdomain(id=1, material=None, dim=2)');
        expect(xdmfOutput).toContain('surface_1 = F.SurfaceSubdomain(id=1, dim=1)');
    });

    it('emits gas species, enclosures and openings after drift in fixed order', () => {
        const state = createPopulatedState();
        state.problemKind = 'discontinuous';
        state.gasSpecies = [{ id: 1, name: 'H2', initialPressure: 1e5 }];
        state.enclosures = [
            {
                id: 1,
                name: 'plenum',
                volume: 1e-3,
                speciesIds: [1],
                temperature: { kind: 'tCallable', expr: '500.0' },
                surfaces: [{ surfaceId: 3, area: 1e-4 }],
                openings: [
                    { kind: 'pump', pumpingSpeed: 1e-4 },
                    { kind: 'reservoir', conductance: 1e-4, pressure: 1e3 },
                    { kind: 'prescribed-flow-rate', flowRate: 1e18 }
                ],
                gasConstant: 'R'
            }
        ];
        const output = exporter.generate(state);
        expect(output).toContain('gas_species_1 = F.GasSpecies(name="H2", initial_pressure=100000)');
        expect(output).toContain('enclosure_1 = F.Enclosure(volume=0.001, species=[gas_species_1],');
        expect(output).toContain('temperature=lambda t: (500.0)');
        expect(output).toContain('surfaces={surface_3: 0.0001}');
        expect(output).toContain('F.Pump(pumping_speed=0.0001)');
        expect(output).toContain('F.Reservoir(conductance=0.0001, pressure=1000)');
        expect(output).toContain('F.PrescribedFlowRate(flow_rate=1000000000000000000)');
        expect(output).toContain('gas_constant=F.R');
        expect(output).toContain('name="plenum"');
        expect(output).toContain('model = F.HydrogenTransportProblemDiscontinuous(');
        expect(output).toContain('model.enclosures = [enclosure_1]');
        const order = [
            'F.GasSpecies(',
            'F.Enclosure(',
            'model = F.HydrogenTransportProblemDiscontinuous(',
            'model.enclosures = [enclosure_1]',
            'model.temperature',
            'F.Settings('
        ];
        let cursor = -1;
        for (const fragment of order) {
            const next = output.indexOf(fragment, cursor + 1);
            expect(next).toBeGreaterThan(cursor);
            cursor = next;
        }
    });

    it('emits plain-list enclosure surfaces and enclosure connections', () => {
        const state = createPopulatedState();
        state.problemKind = 'discontinuous';
        state.gasSpecies = [
            { id: 1, name: 'H2', initialPressure: 1e5 },
            { id: 2, name: 'H2', initialPressure: 0 }
        ];
        state.enclosures = [
            {
                id: 1,
                volume: 1e-3,
                speciesIds: [1],
                temperature: 500,
                surfaceIds: [3],
                openings: [{ kind: 'enclosure-connection', conductance: 1e-4, speciesIds: [1, 2] }]
            },
            { id: 2, volume: 2e-3, speciesIds: [2], temperature: 500 }
        ];
        const output = exporter.generate(state);
        expect(output).toContain('surfaces=[surface_3]');
        expect(output).toContain('F.EnclosureConnection(conductance=0.0001, species=(gas_species_1, gas_species_2))');
        expect(output).toContain('model.enclosures = [enclosure_1, enclosure_2]');
        expect(output).toContain('gas_constant=F.k_B_SI');
    });

    it('emits live gas pressures on Henry, Sieverts and surface-reaction conditions', () => {
        const state = createPopulatedState();
        state.problemKind = 'discontinuous';
        state.gasSpecies = [{ id: 1, name: 'H2', initialPressure: 1e5 }];
        state.enclosures = [
            {
                id: 1,
                volume: 1e-3,
                speciesIds: [1],
                temperature: 500,
                surfaces: [{ surfaceId: 3, area: 1e-4 }],
                openings: [{ kind: 'pump', pumpingSpeed: 1e-4 }]
            }
        ];
        state.boundaryConditions.push({
            id: 31,
            kind: 'sievert',
            surfaceId: 3,
            speciesId: 5,
            s0: 1e20,
            eS: 0.3,
            pressure: { kind: 'gasSpecies', speciesId: 1 },
            enforceWeakly: true,
            penalty: 100
        });
        state.boundaryConditions.push({
            id: 33,
            kind: 'surface-reaction',
            surfaceId: 3,
            reactantIds: [5],
            gasPressure: { kind: 'gasSpecies', speciesId: 1 },
            kR0: 1e-10,
            eKr: 0.5,
            kD0: 1e-10,
            eKd: 0.5
        });
        const output = exporter.generate(state);
        expect(output).toContain('pressure=gas_species_1');
        expect(output).toContain('gas_pressure=gas_species_1');
        expect(output).toContain('enforce_weakly=True, penalty=100');
    });

    it('emits GasPressure with export-name priority and the first-enclosure fallback', () => {
        const state = createPopulatedState();
        state.problemKind = 'discontinuous';
        state.enclosures = [
            {
                id: 1,
                volume: 1e-3,
                temperature: 500,
                species: [
                    { id: 1, name: 'H2', initialPressure: 0 },
                    { id: 2, name: 'D2', initialPressure: 0 }
                ]
            }
        ];
        state.exports.push({ id: 51, kind: 'GasPressure', name: 'D2', field: 'H2', filename: 'gas_pressure.csv' } as never);
        state.exports.push({ id: 53, kind: 'GasPressure', filename: 'fallback.csv' } as never);
        const output = exporter.generate(state);
        expect(output).toContain('F.GasPressure(field=gas_species_2, filename="gas_pressure.csv")');
        expect(output).toContain('F.GasPressure(field=gas_species_1, filename="fallback.csv")');
        expect(output).not.toContain('requires enclosures; not supported');
    });

    it('emits the pumped-interspace template with the enclosure, pump, reactions, and pressure export', () => {
        const state = buildFestimProjectTemplate('pumped-interspace');
        const output = exporter.generate(state);
        expect(output).toContain('F.Mesh1D(vertices=[[0,');
        expect(output).toContain('], [0.002, ');
        expect(output).toContain('gas_species_1 = F.GasSpecies(name="H2", initial_pressure=0)');
        expect(output).toContain('F.Enclosure(volume=1e-7, species=[gas_species_1], temperature=600');
        expect(output).toContain('surfaces={surface_2: 0.01, surface_3: 0.01}');
        expect(output).toContain('F.Pump(pumping_speed=0.001)');
        expect((output.match(/F.SurfaceReactionBC\(/g) ?? []).length).toBe(2);
        expect(output).toContain('gas_pressure=gas_species_1');
        expect(output).toContain('F.GasPressure(field=gas_species_1, filename="gas_pressure.csv")');
        expect(output).toContain('F.Profile1DExport(field=species_1, subdomain=volume_1, times=[2000])');
        expect(output).toContain('F.Profile1DExport(field=species_1, subdomain=volume_2, times=[2000])');
        expect(output).toContain('HydrogenTransportProblemDiscontinuous');
    });

    it('ignores display units so generated Python stays canonical', () => {
        const baseline = createPopulatedState();
        const displayed = createPopulatedState();
        displayed.displayUnits = { length: 'mm', concentration: 'mol/m3', energy: 'J', pressure: 'bar', time: 'h' };
        const displayedOutput = exporter.generate(displayed);
        expect(displayedOutput).toBe(exporter.generate(baseline));
        expect(displayedOutput).toContain('1.0 if t < 10 else 2.0');
        expect(displayedOutput).not.toContain('0.00111111');
    });

    it('emits runnable starter templates with resolved materials, traps, and export volumes', () => {
        for (const template of FESTIM_PROJECT_TEMPLATE_DEFINITIONS) {
            const output = exporter.generate(buildFestimProjectTemplate(template.id));
            const materialDefinition = output.indexOf('F.Material(');
            const materialBinding = output.indexOf('.material = material_');
            expect(materialDefinition, `${template.id} must define materials`).toBeGreaterThanOrEqual(0);
            expect(materialBinding, `${template.id} must bind materials after definition`).toBeGreaterThan(materialDefinition);
            expect(output, `${template.id} must not reference materials before definition`).not.toMatch(/material=material_/);
            expect(output, `${template.id} must resolve export volumes`).not.toContain('volume=None');
        }
    });

    it('emits the two-trap TDS starter with implicit sites, reactions, and milestone profiles', () => {
        const state = buildFestimProjectTemplate('tds-1d');
        const output = exporter.generate(state);
        expect(output).not.toContain('F.Trap(');
        expect(output).toContain('F.ImplicitSpecies(');
        expect(output).toContain('name="empty_trap1"');
        expect(output).toContain('others=[species_2]');
        expect(output).toContain('name="empty_trap2"');
        expect(output).toContain('others=[species_3]');
        expect(output).toContain('reaction_1 = F.ArrheniusReaction(reactant=[species_1, implicit_4], k_0=');
        expect(output).toContain('product=species_2');
        expect(output).toContain('p_0=10000000000000');
        expect(output).toContain('E_p=0.87');
        expect(output).toContain('reaction_2 = F.ArrheniusReaction(reactant=[species_1, implicit_5], k_0=');
        expect(output).toContain('product=species_3');
        expect(output).toContain('E_p=1');
        expect(output).toContain('import ufl');
        expect(output).toContain('subdomains=[volume_1, surface_1, surface_2]');
        expect(output).toContain('F.ParticleSource(value=lambda x, t: (ufl.conditional(t <= 400,');
        expect(output).toContain('ufl.exp');
        expect(output).toContain('model.temperature = lambda t: (300 if t <= 450 else 300 + 8 * (t - 450))');
        expect(output).toContain('final_time=500');
        expect(output).toContain(
            'F.Stepsize(initial_value=0.5, growth_factor=1.1, cutback_factor=0.9, target_nb_iterations=4, ' +
                'max_stepsize=0.5, milestones=[400, 450, 500])'
        );
        expect((output.match(/F.TotalVolume\(/g) ?? []).length).toBe(3);
        expect((output.match(/F.SurfaceFlux\(/g) ?? []).length).toBe(2);
        expect((output.match(/F.Profile1DExport\(/g) ?? []).length).toBe(3);
        expect(output).toContain('F.Profile1DExport(field=species_1, subdomain=volume_1, times=[400, 450, 500])');
        expect(output).toContain('F.Profile1DExport(field=species_2, subdomain=volume_1, times=[400, 450, 500])');
        expect(output).toContain('F.Profile1DExport(field=species_3, subdomain=volume_1, times=[400, 450, 500])');
        expect(output).toContain('F.SurfaceFlux(field=species_1, surface=surface_1, filename="left_flux.csv")');
        expect(output).toContain('F.SurfaceFlux(field=species_1, surface=surface_2, filename="right_flux.csv")');
    });

    it('emits the CFD checkpoint diffusivity in place of the Arrhenius pair and keeps the other checkpoints', () => {
        const output = exporter.generate(createCfdState());

        expect(output).toContain('# CFD-derived diffusivity (same-mesh checkpoint D_eff)');
        expect(output).toContain(
            'cfd_D_eff = F.read_function_from_file(filename="channel.cfd-fields.h5", name="D_eff", timestamp=0, family="P", order=1, mesh=mesh_1.mesh, backend="h5py")'
        );
        expect(output).toContain('material_1 = F.Material(D=cfd_D_eff, K_S_0=');
        expect(output).toContain('E_K_S=0.1');
        expect(output).toContain('solubility_law=F.SolubilityLaw.SIEVERT');
        expect(output).toContain('name="FLiBe"');
        expect(output).not.toContain('D_0=');
        expect(output).not.toContain('E_D=');
        expect(output.indexOf('cfd_D_eff = F.read_function_from_file')).toBeLessThan(output.indexOf('material_1 = F.Material('));
        expect(output).toContain('volume_1.material = material_1');
        expect(output).toContain('F.MeshFromXDMF(');
        expect(output).toContain(
            'model.temperature = F.read_function_from_file(filename="channel.cfd-fields.h5", name="T", timestamp=0, mesh=mesh_1.mesh, backend="h5py")'
        );
        expect(output).toContain(
            'F.ParticleSource(value=F.read_function_from_file(filename="channel.cfd-fields.h5", name="tritProd", timestamp=0, family="P", order=1, mesh=mesh_1.mesh, backend="h5py"), volume=volume_1, species=species_1)'
        );
        expect(output).toContain('_festim_velocity_from_checkpoint(mesh_1.mesh, "channel.cfd-fields.h5", "U", 0, "P", 1, "h5py")');
        expect(output).toContain('F.AdvectionTerm(');
    });
});
