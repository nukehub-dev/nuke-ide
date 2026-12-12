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
import * as fs from 'fs';
import * as path from 'path';
import {
    FESTIM_PROJECT_TEMPLATE_DEFINITIONS,
    FESTIM_TEMPLATE_REF,
    buildFestimProjectTemplate,
    createBlankFestimProjectState,
    getFestimProjectTemplate,
    isTemplateValidated,
    listFestimProjectTemplates,
    previewFestimProjectTemplate,
    templateMeshDirectory,
    templateRequiresBundledMesh
} from './project-templates';
import { FESTIM_STATE_SCHEMA_VERSION, FestimState, createDefaultFestimState, validateFestimState } from './festim-state-schema';
import { isHeatOnlyProject } from './state-classification';

const BENCHMARK_FIXTURE = path.resolve(process.cwd(), 'extensions/festim-studio/tests/e2e/assets/first-wall-benchmark.nuke-festim');
const PUMPED_INTERSPACE_FIXTURE = path.resolve(process.cwd(), 'extensions/festim-studio/tests/e2e/assets/pumped-interspace.nuke-festim');

/** Compare template states without their millisecond creation timestamps. */
function normalizeTimestamps(state: FestimState): FestimState {
    return { ...state, metadata: { ...state.metadata, created: '', modified: '' } };
}

describe('FESTIM project templates', () => {
    it('pins the FESTIM source commit', () => {
        expect(FESTIM_TEMPLATE_REF).toBe('festim-dev/FESTIM@01f90bb2');
    });

    it('ships the twelve starters', () => {
        expect(FESTIM_PROJECT_TEMPLATE_DEFINITIONS.map((entry) => entry.id)).toEqual([
            'tds-1d',
            'permeation-barrier',
            'arc-blanket',
            'arc-blanket-sector',
            'simple-permeation',
            'heat-transfer',
            'pumped-interspace',
            'advection-diffusion',
            'microstructure-2d',
            'cad-component-3d',
            'monoblock-3d',
            'first-wall-benchmark'
        ]);
        expect(listFestimProjectTemplates()).toHaveLength(12);
        for (const template of listFestimProjectTemplates()) {
            expect(template.defaultState).toBeDefined();
            expect(template.whatYouGet.length).toBeGreaterThan(0);
        }
    });

    it('opens every template already validated', () => {
        for (const template of listFestimProjectTemplates()) {
            const result = validateFestimState(template.defaultState);
            expect(result.valid).toBe(true);
            expect(result.summary).toEqual(expect.objectContaining({ errors: 0 }));
            expect(isTemplateValidated(template.id)).toBe(true);
        }
    });

    it('builds the 1D TDS workshop case with two traps and milestone profiles', () => {
        const state = buildFestimProjectTemplate('tds-1d');
        const mesh = state.mesh[0];
        expect(mesh.kind).toBe('mesh1d');
        expect(mesh.coordinateSystem).toBe('cartesian');
        expect(mesh.meshDimension).toBe(1);
        // 200 + 300 + 200 points minus the two shared block endpoints.
        expect(mesh.vertices).toHaveLength(698);
        expect(mesh.vertices?.[0]).toBe(0);
        expect(mesh.vertices?.[697]).toBeCloseTo(20e-6, 15);
        expect(mesh.vertices).toContain(30e-9);
        expect(mesh.vertices).toContain(3e-6);
        expect(state.materials).toEqual([expect.objectContaining({ name: 'Tungsten', d0: 4.1e-7, eD: 0.39 })]);
        const volumes = state.subdomains.filter((entry) => entry.kind === 'volume');
        expect(volumes).toHaveLength(1);
        expect(volumes[0].borders).toEqual([0, 20e-6]);
        expect(volumes[0].materialId).toBe(1);
        const surfaces = state.subdomains.filter((entry) => entry.kind === 'surface');
        expect(surfaces.map((entry) => [entry.id, entry.x])).toEqual([
            [1, 0],
            [2, 20e-6]
        ]);
        expect(state.species).toEqual([
            expect.objectContaining({ id: 1, name: 'H', mobile: true }),
            expect.objectContaining({ id: 2, name: 'trapped_H1', mobile: false }),
            expect.objectContaining({ id: 3, name: 'trapped_H2', mobile: false })
        ]);
        expect(state.traps ?? []).toHaveLength(0);
        const wAtomDensity = 6.3e28 / 6.02214076e23;
        expect(state.implicitSpecies).toEqual([
            expect.objectContaining({ id: 4, name: 'empty_trap1', n: 1.3e-3 * wAtomDensity, others: [2] }),
            expect.objectContaining({ id: 5, name: 'empty_trap2', n: 4e-4 * wAtomDensity, others: [3] })
        ]);
        const trapK0 = 4.1e-7 / (1.1e-10 ** 2 * 6 * wAtomDensity);
        expect(state.reactions).toEqual([
            expect.objectContaining({
                id: 1,
                kind: 'arrhenius',
                name: 'trapping_reaction_1',
                reactants: [1, 4],
                products: [2],
                volumeId: 1,
                k0: trapK0,
                eK: 0.39,
                p0: 1e13,
                eP: 0.87
            }),
            expect.objectContaining({
                id: 2,
                kind: 'arrhenius',
                name: 'trapping_reaction_2',
                reactants: [1, 5],
                products: [3],
                volumeId: 1,
                k0: trapK0,
                eK: 0.39,
                p0: 1e13,
                eP: 1.0
            })
        ]);
        const source = state.sources[0];
        expect(source).toEqual(expect.objectContaining({ kind: 'particle', volumeId: 1, speciesId: 1 }));
        expect(source.value).toEqual(
            expect.objectContaining({
                kind: 'callable',
                args: ['x', 't'],
                expr: expect.stringContaining(`ufl.conditional(t <= 400, ${2.5e19 / 6.02214076e23}, 0)`)
            })
        );
        expect((source.value as { expr: string }).expr).toContain('ufl.exp');
        expect((source.value as { expr: string }).expr).toContain('4.5e-9');
        expect((source.value as { expr: string }).expr).toContain('2.5e-9');
        expect(state.initialConditions.map((entry) => [entry.speciesId, entry.volumeId, entry.value])).toEqual([
            [1, 1, 0],
            [2, 1, 0],
            [3, 1, 0]
        ]);
        expect(state.temperature).toEqual([
            expect.objectContaining({ kind: 'expression', args: ['t'], expr: '300 if t <= 450 else 300 + 8 * (t - 450)' })
        ]);
        expect(state.settings.transient).toBe(true);
        expect(state.settings.finalTime).toBe(500);
        expect(state.settings.atol).toBe(1e-10);
        expect(state.settings.rtol).toBe(1e-10);
        expect(state.settings.stepsize).toEqual({
            initialValue: 0.5,
            growthFactor: 1.1,
            cutbackFactor: 0.9,
            targetNbIterations: 4,
            maxStepsize: 0.5,
            milestones: [400, 450, 500]
        });
        expect(state.boundaryConditions).toEqual([
            expect.objectContaining({ kind: 'fixed-concentration', subdomainId: 1, speciesId: 1, value: 0 }),
            expect.objectContaining({ kind: 'fixed-concentration', subdomainId: 2, speciesId: 1, value: 0 })
        ]);
        expect(state.exports.map((entry) => entry.kind)).toEqual([
            'TotalVolume',
            'TotalVolume',
            'TotalVolume',
            'SurfaceFlux',
            'SurfaceFlux',
            'Profile1D',
            'Profile1D',
            'Profile1D'
        ]);
        expect(state.exports.filter((entry) => entry.kind === 'TotalVolume').map((entry) => [entry.speciesId, entry.filename])).toEqual([
            [1, 'mobile_H_inventory.csv'],
            [2, 'trapped_H1_inventory.csv'],
            [3, 'trapped_H2_inventory.csv']
        ]);
        expect(state.exports.filter((entry) => entry.kind === 'SurfaceFlux').map((entry) => [entry.surfaceId, entry.filename])).toEqual([
            [1, 'left_flux.csv'],
            [2, 'right_flux.csv']
        ]);
        expect(state.exports.filter((entry) => entry.kind === 'Profile1D').map((entry) => [entry.speciesId, entry.times])).toEqual([
            [1, [400, 450, 500]],
            [2, [400, 450, 500]],
            [3, [400, 450, 500]]
        ]);
        expect(validateFestimState(state).valid).toBe(true);
    });

    it('applies TDS parameters to the mesh, implant window, ramp, and milestones', () => {
        const state = buildFestimProjectTemplate('tds-1d', {
            thicknessUm: 50,
            implantTemperatureK: 500,
            rampRateKPerS: 2,
            implantTimeS: 100
        });
        expect(state.mesh[0].vertices?.[697]).toBeCloseTo(50e-6, 15);
        expect(state.subdomains.find((entry) => entry.kind === 'volume')?.borders).toEqual([0, 50e-6]);
        expect(state.temperature[0].expr).toBe('500 if t <= 150 else 500 + 2 * (t - 150)');
        expect(state.sources[0].value).toEqual(expect.objectContaining({ expr: expect.stringContaining('t <= 100') }));
        expect(state.settings.finalTime).toBe(200);
        expect(state.settings.stepsize.milestones).toEqual([100, 150, 200]);
        expect(state.exports.filter((entry) => entry.kind === 'Profile1D').map((entry) => entry.times)).toEqual([
            [100, 150, 200],
            [100, 150, 200],
            [100, 150, 200]
        ]);
        expect(
            previewFestimProjectTemplate('tds-1d', {
                thicknessUm: 50,
                implantTemperatureK: 500,
                rampRateKPerS: 2
            })
        ).toBe('Tungsten · 50 µm · 500 K implant · 2 K/s ramp · two traps');
        expect(validateFestimState(state).valid).toBe(true);
    });

    it('maps the former TDS temperatureK parameter to the implant temperature', () => {
        const state = buildFestimProjectTemplate('tds-1d', { temperatureK: 700 });
        expect(state.temperature[0].expr).toBe('700 if t <= 450 else 700 + 8 * (t - 450)');
        expect(previewFestimProjectTemplate('tds-1d', { temperatureK: 700 })).toBe(
            'Tungsten · 20 µm · 700 K implant · 8 K/s ramp · two traps'
        );
        expect(validateFestimState(state).valid).toBe(true);
    });

    it('builds the permeation barrier with three blocks and two LTE interfaces', () => {
        const state = buildFestimProjectTemplate('permeation-barrier', {
            barrierThicknessUm: 1,
            substrateThicknessMm: 3,
            temperatureK: 600,
            pressurePa: 100,
            penaltyExponent: 10
        });
        const mesh = state.mesh[0];
        expect(mesh.kind).toBe('mesh1d');
        expect(mesh.coordinateSystem).toBe('cartesian');
        expect(mesh.meshDimension).toBe(1);
        // 50 points per block minus the two shared block endpoints.
        expect(mesh.vertices).toHaveLength(148);
        expect(mesh.vertices?.[0]).toBe(0);
        expect(mesh.vertices?.[147]).toBeCloseTo(3.002e-3, 12);
        // The block borders must be actual mesh vertices; otherwise cells
        // straddle the interface and FESTIM leaves them untagged.
        expect(mesh.vertices).toContain(1e-6);
        expect(mesh.vertices).toContain(3.001e-3);
        expect(state.materials.map((entry) => [entry.name, entry.d0, entry.eD, entry.kS0, entry.eKS])).toEqual([
            ['Barrier', 1e-8, 0.39, 1e22, 1.04],
            ['Tungsten', 4.1e-7, 0.39, 1.87e24, 1.04]
        ]);
        const volumes = state.subdomains.filter((entry) => entry.kind === 'volume');
        expect(volumes.map((entry) => entry.id)).toEqual([1, 2, 3]);
        expect(volumes[0].borders).toEqual([0, 1e-6]);
        expect(volumes[1].borders).toEqual([1e-6, 3.001e-3]);
        expect(volumes[2].borders?.[0]).toBeCloseTo(3.001e-3, 12);
        expect(volumes[2].borders?.[1]).toBeCloseTo(3.002e-3, 12);
        expect(volumes.map((entry) => entry.materialId)).toEqual([1, 2, 1]);
        const surfaces = state.subdomains.filter((entry) => entry.kind === 'surface');
        expect(surfaces.map((entry) => entry.id)).toEqual([5, 6]);
        expect(surfaces[0].x).toBe(0);
        expect(surfaces[1].x).toBeCloseTo(3.002e-3, 12);
        expect(state.species).toEqual([expect.objectContaining({ name: 'H', mobile: true, subdomains: [1, 2, 3] })]);
        expect(state.problemKind).toBe('discontinuous');
        expect(state.discontinuousProblem).toEqual([expect.objectContaining({ id: 1 })]);
        expect(state.interfaces).toEqual([
            expect.objectContaining({ id: 3, subdomains: [1, 2], mode: 'lte', method: 'penalty', penaltyTerm: 1e10 }),
            expect.objectContaining({ id: 4, subdomains: [2, 3], mode: 'lte', method: 'penalty', penaltyTerm: 1e10 })
        ]);
        // Surfaces and interfaces share the FESTIM facet namespace.
        const facetIds = [...surfaces.map((entry) => entry.id), ...state.interfaces.map((entry) => entry.id)];
        expect(new Set(facetIds).size).toBe(facetIds.length);
        expect(state.temperature).toEqual([expect.objectContaining({ kind: 'constant', value: 600 })]);
        expect(state.settings.transient).toBe(true);
        expect(state.settings.finalTime).toBe(8e5);
        expect(state.settings.atol).toBe(1);
        expect(state.settings.rtol).toBe(1e-9);
        expect(state.settings.stepsize).toEqual({
            initialValue: 5,
            growthFactor: 1.1,
            cutbackFactor: 0.9,
            targetNbIterations: 4,
            milestones: [100, 17000, 8e5]
        });
        expect(state.boundaryConditions).toEqual([
            expect.objectContaining({ kind: 'sievert', subdomainId: 5, speciesId: 1, s0: 1e22, eS: 1.04, pressure: 100 }),
            expect.objectContaining({ kind: 'fixed-concentration', subdomainId: 6, speciesId: 1, value: 0 })
        ]);
        expect(state.initialConditions.map((entry) => entry.volumeId)).toEqual([1, 2, 3]);
        expect(state.exports.map((entry) => entry.kind)).toEqual([
            'SurfaceFlux',
            'SpeciesExport',
            'SpeciesExport',
            'SpeciesExport',
            'Profile1D',
            'Profile1D',
            'Profile1D'
        ]);
        expect(state.exports.filter((entry) => entry.kind === 'SpeciesExport').map((entry) => entry.subdomainId)).toEqual([1, 2, 3]);
        expect(state.exports.filter((entry) => entry.kind === 'Profile1D').map((entry) => entry.subdomainId)).toEqual([1, 2, 3]);
        expect(state.exports[0]).toEqual(expect.objectContaining({ surfaceId: 6, filename: 'permeation_flux.csv' }));
        expect(validateFestimState(state).valid).toBe(true);
    });

    it('applies permeation-barrier parameters to the mesh, interfaces, and upstream boundary', () => {
        const state = buildFestimProjectTemplate('permeation-barrier', {
            barrierThicknessUm: 2,
            substrateThicknessMm: 5,
            temperatureK: 700,
            pressurePa: 250,
            penaltyExponent: 8
        });
        expect(state.mesh[0].vertices).toHaveLength(148);
        expect(state.mesh[0].vertices).toContain(2e-6);
        expect(state.mesh[0].vertices).toContain(5.002e-3);
        expect(state.mesh[0].vertices?.[147]).toBeCloseTo(5.004e-3, 12);
        const volumes = state.subdomains.filter((entry) => entry.kind === 'volume');
        expect(volumes[0].borders).toEqual([0, 2e-6]);
        expect(volumes[1].borders?.[0]).toBeCloseTo(2e-6, 12);
        expect(volumes[1].borders?.[1]).toBeCloseTo(5.002e-3, 12);
        expect(volumes[2].borders?.[0]).toBeCloseTo(5.002e-3, 12);
        expect(volumes[2].borders?.[1]).toBeCloseTo(5.004e-3, 12);
        expect(state.interfaces.map((entry) => entry.penaltyTerm)).toEqual([1e8, 1e8]);
        expect(state.temperature[0].value).toBe(700);
        expect(state.boundaryConditions[0].pressure).toBe(250);
        expect(
            previewFestimProjectTemplate('permeation-barrier', {
                barrierThicknessUm: 2,
                substrateThicknessMm: 5,
                temperatureK: 700,
                pressurePa: 250
            })
        ).toBe('Barrier 2 µm / W 5 mm / barrier · 700 K · 250 Pa · two LTE interfaces');
        expect(validateFestimState(state).valid).toBe(true);
    });

    it('no longer ships the former monoblock-permeation starter', () => {
        expect(getFestimProjectTemplate('monoblock-permeation')).toBeUndefined();
        expect(buildFestimProjectTemplate('monoblock-permeation').mesh).toEqual([]);
    });

    it('builds the ARC blanket as a cylindrical PbLi annulus', () => {
        const state = buildFestimProjectTemplate('arc-blanket', { innerRadiusMm: 10, outerRadiusMm: 20, temperatureK: 873 });
        expect(state.mesh[0].coordinateSystem).toBe('cylindrical');
        expect(state.materials[0].name).toBe('PbLi');
        expect(state.sources[0].value).toBe(1e18);
        expect(state.exports.map((entry) => entry.kind)).toEqual(['Profile1D', 'SpeciesExport']);
        expect(validateFestimState(state).valid).toBe(true);
    });

    it('builds the ARC V3A blanket sector on the bundled 10-degree mesh', () => {
        const state = buildFestimProjectTemplate('arc-blanket-sector', {
            temperatureK: 900,
            finalTimeS: 745,
            sourceScale: 2e18
        });
        expect(state.mesh).toEqual([
            expect.objectContaining({
                kind: 'xdmf',
                coordinateSystem: 'cartesian',
                meshDimension: 3,
                volumeFile: 'festim-meshes/arc-blanket-sector/volume.xdmf',
                facetFile: 'festim-meshes/arc-blanket-sector/facet.xdmf'
            })
        ]);
        expect(state.materials).toEqual([expect.objectContaining({ name: 'FLiBe', d0: 6.75e-6, eD: 0.615 })]);
        expect(state.species).toEqual([expect.objectContaining({ name: 'T', mobile: true })]);
        expect(state.settings.transient).toBe(true);
        expect(state.settings.finalTime).toBe(745);
        expect(state.settings.stepsize).toEqual({
            initialValue: 1,
            growthFactor: 1.15,
            cutbackFactor: 0.85,
            targetNbIterations: 4,
            maxStepsize: 30
        });
        expect(state.sources).toEqual([expect.objectContaining({ kind: 'particle', value: 2e18, volumeId: 1 })]);
        expect(state.subdomains).toEqual([
            expect.objectContaining({ id: 1, kind: 'volume', name: 'FLiBe blanket' }),
            expect.objectContaining({ id: 1, kind: 'surface', name: 'plasma-facing' }),
            expect.objectContaining({ id: 2, kind: 'surface', name: 'wedge cuts' }),
            expect.objectContaining({ id: 3, kind: 'surface', name: 'outer' })
        ]);
        // Zero concentration on plasma-facing (1) and outer (3) only; the wedge
        // cuts (2) are sector symmetry planes and carry no condition (no-flux).
        expect(state.boundaryConditions).toEqual([
            expect.objectContaining({ kind: 'fixed-concentration', subdomainId: 1, value: 0 }),
            expect.objectContaining({ kind: 'fixed-concentration', subdomainId: 3, value: 0 })
        ]);
        expect(state.boundaryConditions.some((entry) => entry.subdomainId === 2)).toBe(false);
        expect(state.exports.map((entry) => entry.kind)).toEqual(['SpeciesExport', 'TotalVolume', 'SurfaceFlux', 'SurfaceFlux']);
        expect(state.exports.filter((entry) => entry.kind === 'SurfaceFlux').map((entry) => entry.surfaceId)).toEqual([1, 3]);
        expect(validateFestimState(state).valid).toBe(true);
        expect(previewFestimProjectTemplate('arc-blanket-sector', { finalTimeS: 745 })).toContain('745 s transient');
    });

    it('builds the simple permeation case with a Sieverts upstream and downstream flux', () => {
        const state = buildFestimProjectTemplate('simple-permeation', { thicknessUm: 300, temperatureK: 500, pressurePa: 100 });
        const mesh = state.mesh[0];
        expect(mesh.kind).toBe('mesh1d');
        expect(mesh.coordinateSystem).toBe('cartesian');
        expect(mesh.meshDimension).toBe(1);
        expect(mesh.vertices).toHaveLength(201);
        expect(mesh.vertices?.[0]).toBe(0);
        expect(mesh.vertices?.[200]).toBeCloseTo(3e-4, 12);
        expect(state.materials).toEqual([expect.objectContaining({ name: 'Tungsten', d0: 1.9e-7, eD: 0.2 })]);
        expect(state.subdomains.filter((entry) => entry.kind === 'volume')).toHaveLength(1);
        expect(state.subdomains.filter((entry) => entry.kind === 'surface')).toHaveLength(2);
        expect(state.species).toEqual([expect.objectContaining({ name: 'H', mobile: true })]);
        expect(state.initialConditions).toEqual([expect.objectContaining({ volumeId: 1, speciesId: 1, value: 0 })]);
        expect(state.temperature).toEqual([expect.objectContaining({ kind: 'constant', value: 500 })]);
        expect(state.settings.transient).toBe(true);
        expect(state.settings.finalTime).toBe(100);
        expect(state.settings.atol).toBe(1e-2);
        expect(state.settings.rtol).toBe(1e-10);
        expect(state.settings.maxIterations).toBe(10);
        expect(state.settings.stepsize).toEqual({ initialValue: 0.05 });
        expect(state.boundaryConditions).toEqual([
            expect.objectContaining({ kind: 'sievert', subdomainId: 1, speciesId: 1, s0: 4.02e21, eS: 1.04, pressure: 100 }),
            expect.objectContaining({ kind: 'fixed-concentration', subdomainId: 2, speciesId: 1, value: 0 })
        ]);
        expect(state.exports).toEqual([
            expect.objectContaining({ kind: 'SurfaceFlux', speciesId: 1, surfaceId: 2, filename: 'permeation_flux.csv' })
        ]);
        expect(state.sources ?? []).toHaveLength(0);
        expect(validateFestimState(state).valid).toBe(true);
    });

    it('applies simple permeation parameters to the mesh and upstream boundary', () => {
        const state = buildFestimProjectTemplate('simple-permeation', { thicknessUm: 500, temperatureK: 700, pressurePa: 250 });
        expect(state.mesh[0].vertices).toHaveLength(201);
        expect(state.mesh[0].vertices?.[200]).toBeCloseTo(5e-4, 12);
        expect(state.subdomains.find((entry) => entry.kind === 'volume')?.borders).toEqual([0, 5e-4]);
        expect(state.temperature[0].value).toBe(700);
        expect(state.boundaryConditions[0].pressure).toBe(250);
        expect(previewFestimProjectTemplate('simple-permeation', { thicknessUm: 500, temperatureK: 700, pressurePa: 250 })).toBe(
            'Simple permeation · 500 µm · 700 K · 250 Pa upstream'
        );
        expect(validateFestimState(state).valid).toBe(true);
    });

    it('builds the 2D heat-transfer starter as a heat-only workshop case', () => {
        const state = buildFestimProjectTemplate('heat-transfer');
        expect(state.mesh[0]).toEqual(
            expect.objectContaining({
                kind: 'xdmf',
                meshDimension: 2,
                volumeFile: 'festim-meshes/unit-square-2d/volume.xdmf',
                facetFile: 'festim-meshes/unit-square-2d/facet.xdmf',
                meshName: 'Grid',
                volumeMeshtagsName: 'Grid',
                surfaceMeshtagsName: 'Grid'
            })
        );
        const volumes = state.subdomains.filter((entry) => entry.kind === 'volume');
        expect(volumes.map((entry) => [entry.id, entry.materialId])).toEqual([[1, 1]]);
        const surfaces = state.subdomains.filter((entry) => entry.kind === 'surface');
        expect(surfaces.map((entry) => [entry.id, entry.name])).toEqual([
            [1, 'bottom'],
            [2, 'top'],
            [3, 'left'],
            [4, 'right']
        ]);
        expect(state.materials).toEqual([
            expect.objectContaining({
                id: 1,
                name: 'Steel-like',
                d0: 4.1e-7,
                eD: 0.39,
                thermalConductivity: { kind: 'callable', args: ['T'], expr: '3 + 0.1 * T' }
            })
        ]);
        expect(state.sources).toEqual([
            expect.objectContaining({
                id: 1,
                kind: 'heat',
                volumeId: 1,
                value: { kind: 'callable', args: ['x'], expr: '1 + 0.1 * x[0]' }
            })
        ]);
        expect(state.boundaryConditions.map((entry) => [entry.id, entry.kind, entry.subdomainId])).toEqual([
            [1, 'fixed-temperature', 3],
            [2, 'heat-flux', 1],
            [3, 'heat-flux', 2],
            [4, 'heat-flux', 4]
        ]);
        expect(state.boundaryConditions[0].value).toEqual(
            expect.objectContaining({ kind: 'callable', args: ['x'], expr: '350 + 20 * ufl.cos(x[0]) * ufl.sin(x[1])' })
        );
        expect(state.boundaryConditions[1].value).toEqual(
            expect.objectContaining({ kind: 'callable', args: ['x', 'T'], expr: '(100 * x[0]) * (300 + 3 * x[1] - T)' })
        );
        expect(state.boundaryConditions[2].value).toEqual(state.boundaryConditions[1].value);
        expect(state.boundaryConditions[3].value).toEqual(
            expect.objectContaining({ kind: 'callable', args: ['x'], expr: '10 + 3 * ufl.cos(x[0]) + ufl.sin(x[1])' })
        );
        expect(state.heatProblem).toEqual([
            expect.objectContaining({
                id: 1,
                transient: false,
                handoff: false,
                settings: expect.objectContaining({
                    transient: false,
                    atol: 1e-9,
                    rtol: 1e-9,
                    maxIterations: 10,
                    elementDegree: 1
                })
            })
        ]);
        expect(state.species).toEqual([]);
        expect(state.temperature).toEqual([]);
        expect(state.initialConditions).toEqual([]);
        expect(state.interfaces).toEqual([]);
        expect(state.enclosures).toEqual([]);
        expect(state.driftTerms).toEqual([]);
        expect(state.exports).toEqual([{ id: 1, kind: 'TemperatureExport', filename: 'temperature.vtkhdf', format: 'vtkhdf' }]);
        expect(isHeatOnlyProject(state)).toBe(true);
        const card = FESTIM_PROJECT_TEMPLATE_DEFINITIONS.find((entry) => entry.id === 'heat-transfer');
        expect(card).toEqual(
            expect.objectContaining({
                name: 'Heat transfer',
                description: '2D steady conduction with a volumetric source and mixed thermal boundaries.',
                whatYouGet: [
                    'Bundled 2D unit-square mesh',
                    'Volumetric heat source and mixed BCs',
                    'Temperature field in the native viewer'
                ]
            })
        );
        expect(previewFestimProjectTemplate('heat-transfer')).toBe('2D unit square · source ×1 · left 350 K · convection ×100');
        expect(validateFestimState(state).valid).toBe(true);
    });

    it('applies heat-transfer parameters to the source and thermal boundaries', () => {
        const state = buildFestimProjectTemplate('heat-transfer', { sourceScale: 2, coldSideK: 400, hScale: 250 });
        expect(state.sources[0].value).toEqual(expect.objectContaining({ expr: '2 * (1 + 0.1 * x[0])' }));
        expect(state.boundaryConditions[0].value).toEqual(expect.objectContaining({ expr: '400 + 20 * ufl.cos(x[0]) * ufl.sin(x[1])' }));
        expect(state.boundaryConditions[1].value).toEqual(expect.objectContaining({ expr: '(250 * x[0]) * (300 + 3 * x[1] - T)' }));
        expect(previewFestimProjectTemplate('heat-transfer', { sourceScale: 2, coldSideK: 400, hScale: 250 })).toBe(
            '2D unit square · source ×2 · left 400 K · convection ×250'
        );
        expect(validateFestimState(state).valid).toBe(true);
    });

    it('builds the 2D advection-diffusion starter with a parabolic velocity and an outflow', () => {
        const state = buildFestimProjectTemplate('advection-diffusion');
        expect(state.mesh[0]).toEqual(
            expect.objectContaining({
                kind: 'xdmf',
                meshDimension: 2,
                volumeFile: 'festim-meshes/unit-square-2d/volume.xdmf',
                facetFile: 'festim-meshes/unit-square-2d/facet.xdmf',
                meshName: 'Grid'
            })
        );
        expect(state.subdomains.filter((entry) => entry.kind === 'surface').map((entry) => entry.id)).toEqual([1, 2, 3, 4]);
        expect(state.materials).toEqual([expect.objectContaining({ id: 1, d0: 1, eD: 0 })]);
        expect(state.species).toEqual([expect.objectContaining({ id: 1, name: 'H', mobile: true })]);
        expect(state.temperature).toEqual([expect.objectContaining({ kind: 'constant', value: 500 })]);
        expect(state.driftTerms).toEqual([
            expect.objectContaining({
                id: 1,
                kind: 'advection',
                speciesId: 1,
                subdomainId: 1,
                velocity: {
                    kind: 'expression',
                    args: ['x'],
                    components: ['-4 * 0.001 * x[1] * (x[1] - 1)', '0.0']
                },
                velocityMagnitude: 0.001
            })
        ]);
        expect(state.boundaryConditions.map((entry) => [entry.kind, entry.subdomainId])).toEqual([
            ['fixed-concentration', 1],
            ['fixed-concentration', 2],
            ['fixed-concentration', 3],
            ['outflow', 4]
        ]);
        expect(state.settings.transient).toBe(false);
        expect(state.settings.atol).toBe(1e-10);
        expect(state.settings.rtol).toBe(1e-10);
        expect(state.exports).toEqual([{ id: 1, kind: 'SpeciesExport', speciesId: 1, filename: 'hydrogen.vtkhdf', format: 'vtkhdf' }]);
        const card = FESTIM_PROJECT_TEMPLATE_DEFINITIONS.find((entry) => entry.id === 'advection-diffusion');
        expect(card).toEqual(
            expect.objectContaining({
                name: 'Advection-diffusion',
                description: '2D unit-square transport with a parabolic channel velocity and an outflow boundary.',
                whatYouGet: ['Bundled 2D mesh', 'Parabolic velocity + OutflowBC', 'Concentration field in the viewer']
            })
        );
        expect(previewFestimProjectTemplate('advection-diffusion')).toBe('2D unit square · 1 mm/s centerline · 500 K · outflow right');
        expect(validateFestimState(state).valid).toBe(true);
    });

    it('applies advection-diffusion centerline velocity and temperature parameters', () => {
        const state = buildFestimProjectTemplate('advection-diffusion', { velocityMmPerS: 5, temperatureK: 700 });
        expect(state.driftTerms[0].velocity).toEqual(expect.objectContaining({ components: ['-4 * 0.005 * x[1] * (x[1] - 1)', '0.0'] }));
        expect(state.driftTerms[0].velocityMagnitude).toBe(0.005);
        expect(state.temperature[0].value).toBe(700);
        expect(previewFestimProjectTemplate('advection-diffusion', { velocityMmPerS: 5, temperatureK: 700 })).toBe(
            '2D unit square · 5 mm/s centerline · 700 K · outflow right'
        );
        expect(validateFestimState(state).valid).toBe(true);
    });

    it('builds the 2D microstructure starter on the bundled Voronoi mesh', () => {
        const state = buildFestimProjectTemplate('microstructure-2d');
        expect(state.mesh[0]).toEqual(
            expect.objectContaining({
                kind: 'xdmf',
                meshDimension: 2,
                volumeFile: 'festim-meshes/microstructure-2d/volume.xdmf',
                facetFile: 'festim-meshes/microstructure-2d/facet.xdmf',
                meshName: 'Grid',
                volumeMeshtagsName: 'Grid',
                surfaceMeshtagsName: 'Grid'
            })
        );
        const volumes = state.subdomains.filter((entry) => entry.kind === 'volume');
        expect(volumes.map((entry) => [entry.id, entry.name, entry.materialId])).toEqual([
            [1, 'grain', 1],
            [2, 'grain_boundary', 2]
        ]);
        expect(state.materials).toEqual([
            expect.objectContaining({ id: 1, name: 'grain', d0: 1e-7, eD: 0.5 }),
            expect.objectContaining({ id: 2, name: 'grain boundary', d0: 1e-6, eD: 0.4 })
        ]);
        expect(state.materials.every((entry) => entry.kS0 === undefined && entry.eKS === undefined)).toBe(true);
        const surfaces = state.subdomains.filter((entry) => entry.kind === 'surface');
        expect(surfaces.map((entry) => [entry.id, entry.name])).toEqual([
            [1, 'left'],
            [2, 'right']
        ]);
        expect(state.regionLinks?.map((entry) => [entry.selector, entry.id, entry.kind])).toEqual([
            ['grain', 1, 'volume'],
            ['grain_boundary', 2, 'volume'],
            ['left', 1, 'surface'],
            ['right', 2, 'surface']
        ]);
        expect(state.species).toEqual([expect.objectContaining({ id: 1, name: 'H', mobile: true })]);
        expect(state.temperature).toEqual([expect.objectContaining({ kind: 'constant', value: 500 })]);
        expect(state.settings.transient).toBe(false);
        expect(state.settings.atol).toBe(1e-10);
        expect(state.settings.rtol).toBe(1e-10);
        expect(state.boundaryConditions).toEqual([
            expect.objectContaining({ kind: 'fixed-concentration', subdomainId: 1, speciesId: 1, value: 0 }),
            expect.objectContaining({ kind: 'fixed-concentration', subdomainId: 2, speciesId: 1, value: 1 })
        ]);
        expect(state.exports).toEqual([
            { id: 1, kind: 'SpeciesExport', speciesId: 1, filename: 'hydrogen.vtkhdf', format: 'vtkhdf' },
            { id: 2, kind: 'TotalVolume', speciesId: 1, volumeId: 1, filename: 'grain_inventory.csv' },
            { id: 3, kind: 'TotalVolume', speciesId: 1, volumeId: 2, filename: 'grain_boundary_inventory.csv' }
        ]);
        expect(state.sources).toEqual([]);
        expect(state.initialConditions).toEqual([]);
        expect(state.interfaces).toEqual([]);
        expect(state.enclosures).toEqual([]);
        expect(state.driftTerms).toEqual([]);
        expect(state.heatProblem).toEqual([]);
        const card = FESTIM_PROJECT_TEMPLATE_DEFINITIONS.find((entry) => entry.id === 'microstructure-2d');
        expect(card).toEqual(
            expect.objectContaining({
                name: 'Microstructure 2D',
                description: 'Deterministic 2D grain/grain-boundary mesh with two materials and a steady permeation field.',
                badge: 'Advanced',
                whatYouGet: ['Bundled 6-grain Voronoi mesh', 'Grain and grain-boundary materials', 'Steady H field in the viewer'],
                parameters: []
            })
        );
        expect(previewFestimProjectTemplate('microstructure-2d')).toBe('6-grain Voronoi · grain/grain-boundary tags · steady H 0 → 1');
        expect(validateFestimState(state).valid).toBe(true);
    });

    it('builds the pumped interspace with two blocks, an H2 enclosure, and a pump', () => {
        const state = buildFestimProjectTemplate('pumped-interspace');
        const mesh = state.mesh[0];
        expect(mesh.kind).toBe('mesh1d');
        expect(mesh.coordinateSystem).toBe('cartesian');
        expect(mesh.meshDimension).toBe(1);
        expect(mesh.blocks).toHaveLength(2);
        expect(mesh.blocks?.[0]).toHaveLength(60);
        expect(mesh.blocks?.[1]).toHaveLength(60);
        expect(mesh.blocks?.[0][0]).toBe(0);
        expect(mesh.blocks?.[0][59]).toBeCloseTo(1e-3, 15);
        expect(mesh.blocks?.[1][0]).toBeCloseTo(2e-3, 15);
        expect(mesh.blocks?.[1][59]).toBeCloseTo(3e-3, 15);
        expect(state.materials).toEqual([expect.objectContaining({ name: 'Tungsten', d0: 1e-7, eD: 0.2 })]);
        const volumes = state.subdomains.filter((entry) => entry.kind === 'volume');
        expect(volumes.map((entry) => [entry.id, entry.borders, entry.materialId])).toEqual([
            [1, [0, 1e-3], 1],
            [2, [2e-3, 3e-3], 1]
        ]);
        const surfaces = state.subdomains.filter((entry) => entry.kind === 'surface');
        expect(surfaces.map((entry) => [entry.id, entry.x])).toEqual([
            [1, 0],
            [2, 1e-3],
            [3, 2e-3],
            [4, 3e-3]
        ]);
        expect(state.species).toEqual([expect.objectContaining({ name: 'H', mobile: true, subdomains: [1, 2] })]);
        expect(state.problemKind).toBe('discontinuous');
        expect(state.discontinuousProblem).toEqual([expect.objectContaining({ id: 1 })]);
        expect(state.temperature).toEqual([expect.objectContaining({ kind: 'constant', value: 600 })]);
        expect(state.enclosures).toEqual([
            expect.objectContaining({
                id: 1,
                volume: 1e-7,
                species: [{ id: 1, name: 'H2', initialPressure: 0 }],
                temperature: 600,
                surfaces: [
                    { surfaceId: 2, area: 1e-2 },
                    { surfaceId: 3, area: 1e-2 }
                ],
                openings: [{ kind: 'pump', pumpingSpeed: 1e-3 }]
            })
        ]);
        expect(state.initialConditions.map((entry) => [entry.speciesId, entry.volumeId, entry.value])).toEqual([
            [1, 1, 0],
            [1, 2, 0]
        ]);
        expect(state.boundaryConditions).toEqual([
            expect.objectContaining({ kind: 'fixed-concentration', subdomainId: 1, speciesId: 1, value: 1e21 }),
            expect.objectContaining({ kind: 'fixed-concentration', subdomainId: 4, speciesId: 1, value: 0 }),
            expect.objectContaining({
                kind: 'surface-reaction',
                subdomainId: 2,
                reactantIds: [1, 1],
                gasPressure: { kind: 'gasSpecies', speciesId: 1 },
                kR0: 1e-26,
                eKr: 0,
                kD0: 1e14,
                eKd: 0
            }),
            expect.objectContaining({
                kind: 'surface-reaction',
                subdomainId: 3,
                reactantIds: [1, 1],
                gasPressure: { kind: 'gasSpecies', speciesId: 1 },
                kR0: 1e-26,
                eKr: 0,
                kD0: 1e14,
                eKd: 0
            })
        ]);
        expect(state.settings.transient).toBe(true);
        expect(state.settings.finalTime).toBe(2000);
        expect(state.settings.atol).toBe(1e10);
        expect(state.settings.rtol).toBe(1e-10);
        expect(state.settings.stepsize).toEqual({ initialValue: 20 });
        expect(state.exports.map((entry) => entry.kind)).toEqual(['GasPressure', 'Profile1D', 'Profile1D', 'TotalVolume', 'TotalVolume']);
        expect(state.exports[0]).toEqual(expect.objectContaining({ name: 'H2', filename: 'gas_pressure.csv' }));
        expect(state.exports.filter((entry) => entry.kind === 'Profile1D').map((entry) => [entry.subdomainId, entry.times])).toEqual([
            [1, [2000]],
            [2, [2000]]
        ]);
        expect(state.exports.filter((entry) => entry.kind === 'TotalVolume').map((entry) => entry.volumeId)).toEqual([1, 2]);
        expect(validateFestimState(state).valid).toBe(true);
    });

    it('applies pumped-interspace parameters including the no-pump baseline', () => {
        const pumped = buildFestimProjectTemplate('pumped-interspace', { pumpSpeed: 0, gapMm: 2, layerMm: 0.5, temperatureK: 800 });
        const mesh = pumped.mesh[0];
        expect(mesh.blocks?.[0][59]).toBeCloseTo(5e-4, 15);
        expect(mesh.blocks?.[1][0]).toBeCloseTo(2.5e-3, 15);
        expect(mesh.blocks?.[1][59]).toBeCloseTo(3e-3, 15);
        expect(pumped.subdomains.filter((entry) => entry.kind === 'surface').map((entry) => entry.x)).toEqual([0, 5e-4, 2.5e-3, 3e-3]);
        expect(pumped.enclosures[0].openings).toEqual([{ kind: 'pump', pumpingSpeed: 0 }]);
        expect(pumped.enclosures[0].temperature).toBe(800);
        expect(pumped.temperature[0].value).toBe(800);
        expect(previewFestimProjectTemplate('pumped-interspace', { pumpSpeed: 0, gapMm: 2, layerMm: 0.5, temperatureK: 800 })).toBe(
            'Two W membranes · 0.5 mm each · 2 mm H2 gap · 800 K · pump 0 m³/s'
        );
        expect(validateFestimState(pumped).valid).toBe(true);
    });

    it('builds the 3D layered component on the bundled XDMF mesh', () => {
        const state = buildFestimProjectTemplate('cad-component-3d');
        expect(state.mesh[0]).toEqual(
            expect.objectContaining({
                kind: 'xdmf',
                meshDimension: 3,
                volumeFile: 'festim-meshes/cad-component-3d/volume.xdmf',
                facetFile: 'festim-meshes/cad-component-3d/facet.xdmf',
                meshName: 'Grid',
                volumeMeshtagsName: 'Grid',
                surfaceMeshtagsName: 'Grid'
            })
        );
        expect(state.subdomains.filter((entry) => entry.kind === 'volume')).toHaveLength(2);
        expect(state.subdomains.filter((entry) => entry.kind === 'surface')).toHaveLength(2);
        expect(state.boundaryConditions.map((entry) => entry.kind)).toEqual(['fixed-concentration', 'fixed-concentration']);
        expect(state.exports.map((entry) => entry.kind)).toEqual(['SpeciesExport', 'TotalVolume', 'TotalVolume']);
        expect(validateFestimState(state).valid).toBe(true);
    });

    it('builds the 3D monoblock on the bundled task 08 mesh with two LTE interfaces', () => {
        const state = buildFestimProjectTemplate('monoblock-3d', { penaltyExponent: 18 });
        expect(state.mesh[0]).toEqual(
            expect.objectContaining({
                kind: 'xdmf',
                meshDimension: 3,
                volumeFile: 'festim-meshes/monoblock-3d/volume.xdmf',
                facetFile: 'festim-meshes/monoblock-3d/facet.xdmf',
                meshName: 'Grid',
                volumeMeshtagsName: 'Grid',
                surfaceMeshtagsName: 'Grid'
            })
        );
        expect(state.subdomains.filter((entry) => entry.kind === 'volume').map((entry) => entry.id)).toEqual([6, 7, 8]);
        expect(state.subdomains.filter((entry) => entry.kind === 'surface').map((entry) => entry.id)).toEqual([9, 10, 11, 12, 13, 14, 15]);
        expect(state.materials.map((entry) => [entry.name, entry.d0, entry.eD, entry.kS0, entry.eKS])).toEqual([
            ['Tungsten', 4.1e-7, 0.39, 1.87e24, 1.04],
            ['Copper', 6.6e-7, 0.387, 3.14e24, 0.572],
            ['CuCrZr', 3.92e-7, 0.418, 4.28e23, 0.387]
        ]);
        expect(state.species[0].subdomains).toEqual([6, 7, 8]);
        expect(state.problemKind).toBe('discontinuous');
        expect(state.interfaces).toEqual([
            expect.objectContaining({
                id: 16,
                subdomains: [6, 7],
                mode: 'lte',
                method: 'penalty',
                penaltyTerm: 1e18
            }),
            expect.objectContaining({
                id: 17,
                subdomains: [7, 8],
                mode: 'lte',
                method: 'penalty',
                penaltyTerm: 1e18
            })
        ]);
        expect(state.settings.transient).toBe(false);
        expect(state.heatProblem).toHaveLength(1);
        expect(state.heatProblem[0]).toEqual(
            expect.objectContaining({
                id: 1,
                transient: false,
                handoff: true,
                settings: expect.objectContaining({ atol: 1e-8, rtol: 1e-10 })
            })
        );
        expect(state.temperature).toEqual([{ id: 1, kind: 'heat-handoff', heatProblemId: 1 }]);
        expect(state.boundaryConditions).toHaveLength(9);
        expect(state.boundaryConditions[0].subdomainId).toBe(9);
        expect(state.boundaryConditions[0].value).toEqual(
            expect.objectContaining({ kind: 'callable', args: ['T'], expr: expect.stringContaining('ufl.exp') })
        );
        expect(state.boundaryConditions.slice(1, 7).every((entry) => entry.value === 0)).toBe(true);
        expect(state.boundaryConditions[7]).toEqual({
            id: 8,
            kind: 'heat-flux',
            subdomainId: 9,
            value: 10e6
        });
        expect(state.boundaryConditions[8]).toEqual({
            id: 9,
            kind: 'heat-flux',
            subdomainId: 10,
            value: expect.objectContaining({ kind: 'callable', args: ['T'], expr: '7e4 * (323 - T)' })
        });
        expect(state.exports.map((entry) => entry.kind)).toEqual([
            'SpeciesExport',
            'SpeciesExport',
            'SpeciesExport',
            'TotalVolume',
            'TotalVolume',
            'TotalVolume',
            'SurfaceFlux',
            'SurfaceFlux',
            'SurfaceFlux',
            'SurfaceFlux',
            'SurfaceFlux',
            'SurfaceFlux',
            'TemperatureExport'
        ]);
        expect(state.regionLinks?.map((entry) => entry.selector)).toEqual([
            'bottom',
            'cooling_surface',
            'copper',
            'cucrzr',
            'poloidal_copper',
            'poloidal_cucrzr',
            'poloidal_tungsten',
            'top_surface',
            'toroidal',
            'tungsten'
        ]);
        expect(validateFestimState(state).valid).toBe(true);
    });

    it('builds the monoblock heat handoff and scales the LTE penalty', () => {
        const light = buildFestimProjectTemplate('monoblock-3d', { penaltyExponent: 20 });
        const heavy = buildFestimProjectTemplate('monoblock-3d', { penaltyExponent: 10 });
        expect(light.interfaces[0].penaltyTerm).toBe(1e20);
        expect(heavy.interfaces[0].penaltyTerm).toBe(1e10);
        expect(light.temperature[0].kind).toBe('heat-handoff');
        expect(light.heatProblem[0].settings?.atol).toBe(1e-8);
        expect(validateFestimState(light).valid).toBe(true);
        expect(validateFestimState(heavy).valid).toBe(true);
    });

    it('builds the first-wall benchmark as a transient outgassing case', () => {
        const state = buildFestimProjectTemplate('first-wall-benchmark');
        expect(state.mesh[0]).toEqual(
            expect.objectContaining({
                kind: 'xdmf',
                meshDimension: 3,
                volumeFile: 'festim-meshes/cad-component-3d/volume.xdmf',
                facetFile: 'festim-meshes/cad-component-3d/facet.xdmf'
            })
        );
        expect(state.settings.transient).toBe(true);
        expect(state.settings.finalTime).toBe(20);
        expect(state.settings.stepsize).toEqual({ initialValue: 0.5, maxStepsize: 0.5 });
        expect(state.initialConditions.map((entry) => entry.volumeId)).toEqual([1, 2]);
        expect(state.initialConditions.map((entry) => entry.value)).toEqual([1e20, 1e20]);
        expect(state.boundaryConditions.every((entry) => entry.kind === 'fixed-concentration' && entry.value === 0)).toBe(true);
        expect(state.exports.map((entry) => entry.kind)).toEqual(['TotalVolume', 'SurfaceFlux']);
        expect(state.exports[0].filename).toBe('benchmark_armour_inventory.csv');
        expect(state.exports[1].filename).toBe('benchmark_front_flux.csv');
        expect(FESTIM_PROJECT_TEMPLATE_DEFINITIONS.find((entry) => entry.id === 'first-wall-benchmark')?.badge).toBe('Benchmark');
        expect(validateFestimState(state).valid).toBe(true);
    });

    it('keeps the committed benchmark fixture in sync with the template', () => {
        const project = JSON.parse(fs.readFileSync(BENCHMARK_FIXTURE, 'utf-8')) as { version: string; state: FestimState };
        expect(project.version).toBe(FESTIM_STATE_SCHEMA_VERSION);
        expect(validateFestimState(project.state).valid).toBe(true);
        expect(normalizeTimestamps(project.state)).toEqual(normalizeTimestamps(buildFestimProjectTemplate('first-wall-benchmark')));
    });

    it('keeps the committed pumped-interspace fixture in sync with the template', () => {
        const project = JSON.parse(fs.readFileSync(PUMPED_INTERSPACE_FIXTURE, 'utf-8')) as { version: string; state: FestimState };
        expect(project.version).toBe(FESTIM_STATE_SCHEMA_VERSION);
        expect(validateFestimState(project.state).valid).toBe(true);
        expect(normalizeTimestamps(project.state)).toEqual(normalizeTimestamps(buildFestimProjectTemplate('pumped-interspace')));
    });

    it('materializes the bundled mesh for the cards that ship one', () => {
        expect(templateRequiresBundledMesh('cad-component-3d')).toBe(true);
        expect(templateRequiresBundledMesh('first-wall-benchmark')).toBe(true);
        expect(templateRequiresBundledMesh('monoblock-3d')).toBe(true);
        expect(templateRequiresBundledMesh('heat-transfer')).toBe(true);
        expect(templateRequiresBundledMesh('advection-diffusion')).toBe(true);
        expect(templateRequiresBundledMesh('microstructure-2d')).toBe(true);
        expect(templateRequiresBundledMesh('tds-1d')).toBe(false);
        expect(templateRequiresBundledMesh('permeation-barrier')).toBe(false);
        expect(templateRequiresBundledMesh('simple-permeation')).toBe(false);
        expect(templateRequiresBundledMesh('blank')).toBe(false);
        expect(templateMeshDirectory('cad-component-3d')).toBe('festim-meshes/cad-component-3d');
        expect(templateMeshDirectory('first-wall-benchmark')).toBe('festim-meshes/cad-component-3d');
        expect(templateMeshDirectory('monoblock-3d')).toBe('festim-meshes/monoblock-3d');
        expect(templateMeshDirectory('heat-transfer')).toBe('festim-meshes/unit-square-2d');
        expect(templateMeshDirectory('advection-diffusion')).toBe('festim-meshes/unit-square-2d');
        expect(templateMeshDirectory('microstructure-2d')).toBe('festim-meshes/microstructure-2d');
        expect(templateMeshDirectory('tds-1d')).toBeUndefined();
        expect(templateMeshDirectory('permeation-barrier')).toBeUndefined();
        expect(templateMeshDirectory('simple-permeation')).toBeUndefined();
    });

    it('clamps out-of-range parameters instead of failing', () => {
        const state = buildFestimProjectTemplate('tds-1d', { thicknessUm: 500, implantTemperatureK: -1 });
        expect(validateFestimState(state).valid).toBe(true);
        const vertices = state.mesh[0].vertices ?? [];
        expect(vertices[vertices.length - 1]).toBeCloseTo(100e-6);
        expect(state.temperature[0].expr).toContain('300 if t <= 450');
    });

    it('previews one line per template', () => {
        for (const template of FESTIM_PROJECT_TEMPLATE_DEFINITIONS) {
            const preview = previewFestimProjectTemplate(template.id);
            expect(preview.length).toBeGreaterThan(0);
            expect(preview).not.toContain('\n');
        }
    });

    it('looks up and falls back cleanly', () => {
        expect(getFestimProjectTemplate('tds-1d')?.id).toBe('tds-1d');
        expect(getFestimProjectTemplate('missing')).toBeUndefined();
        expect(buildFestimProjectTemplate('missing')).toEqual(expect.objectContaining({ mesh: [] }));
        // The two calls stamp their own millisecond timestamp, so normalize it
        // before comparing the schema defaults.
        expect(normalizeTimestamps(createBlankFestimProjectState())).toEqual(normalizeTimestamps(createDefaultFestimState()));
    });
});
