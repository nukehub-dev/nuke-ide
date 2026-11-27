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
 * Runnable project templates for common FESTIM transport models.
 *
 * Every builder returns a complete {@link FestimState} using the same schema
 * as an imported or user-authored project — there is no second template
 * format. The starter set follows the upstream FESTIM workshop examples plus
 * the NukeIDE-authored first-wall benchmark, and each template is pinned to
 * {@link FESTIM_TEMPLATE_REF} so a template drift surfaces as a renamespaced
 * commit bump, not a silent behavior change.
 *
 * Templates open already validated (`validateFestimState().valid` is true);
 * the generated `model.py` is an export, never the durable artifact.
 *
 * @module festim-studio/common
 */

import { FESTIM_STATE_SCHEMA_VERSION, FestimState, createDefaultFestimState, validateFestimState } from './festim-state-schema';

/** FESTIM source this template set was ported from (commit-pinned). */
export const FESTIM_TEMPLATE_REF = 'festim-dev/FESTIM@01f90bb2';

/** Numeric/string template parameter values keyed by parameter name. */
export type FestimProjectTemplateParameters = Record<string, number | string | undefined>;

/** Template identifier for the shipped FESTIM starter cases. */
export type FestimProjectTemplateType =
    'tds-1d' | 'monoblock-permeation' | 'arc-blanket' | 'permeator-probe' | 'cad-component-3d' | 'first-wall-benchmark';

/** Workspace-relative directory the 3D starter mesh is materialized into. */
export const CAD_3D_TEMPLATE_MESH_DIRECTORY = 'festim-meshes/cad-component-3d';

/** Parameter descriptor shown in the New Project picker. */
export interface FestimProjectTemplateParameter {
    readonly key: string;
    readonly label: string;
    readonly unit?: string;
    readonly default: number;
    readonly min: number;
    readonly max: number;
    readonly step: number;
}

/** Template card metadata shown in the New Project dialog. */
export interface FestimProjectTemplate {
    readonly id: FestimProjectTemplateType;
    readonly name: string;
    readonly description: string;
    readonly icon: string;
    readonly whatYouGet: readonly string[];
    readonly parameters: readonly FestimProjectTemplateParameter[];
    readonly requires: string;
    /** Optional short label shown on the picker card (for example `Benchmark`). */
    readonly badge?: string;
    /** Default state built by {@link buildFestimProjectTemplate}. */
    readonly defaultState: FestimState;
}

/** Whether a template materializes the bundled 3D layered mesh on creation. */
export function templateRequiresBundled3dMesh(id: string): boolean {
    return id === 'cad-component-3d' || id === 'first-wall-benchmark';
}

/** Clamp a numeric parameter to a safe range. */
function numericParameter(parameters: FestimProjectTemplateParameters, key: string, fallback: number, min: number, max: number): number {
    const value = Number(parameters[key]);
    const selected = Number.isFinite(value) ? value : fallback;
    return Math.min(Math.max(selected, min), max);
}

/** Uniform vertices between min and max (inclusive), bounded to at least two points. */
function uniformVertices(min: number, max: number, count: number): number[] {
    const n = Math.max(2, Math.min(2000, Math.floor(count) || 2));
    const vertices: number[] = [];
    for (let index = 0; index < n; index += 1) {
        vertices.push(min + ((max - min) * index) / (n - 1));
    }
    return vertices;
}

/** Base state with stable timestamps and the schema default settings. */
function baseState(name: string): FestimState {
    const state = createDefaultFestimState();
    const now = new Date().toISOString();
    state.metadata = { version: FESTIM_STATE_SCHEMA_VERSION, name, created: now, modified: now };
    return state;
}

/** One transient 1D TDS case: tungsten wall, hydrogen with one trap, Sievert inlet. */
function buildTds1d(parameters: FestimProjectTemplateParameters): FestimState {
    const thickness = numericParameter(parameters, 'thicknessMm', 1, 0.1, 5) / 1000;
    const temperature = numericParameter(parameters, 'temperatureK', 573, 300, 1200);
    const state = baseState('1D TDS — tungsten wall with one trap');
    state.mesh = [{ id: 1, kind: 'mesh1d', coordinateSystem: 'cartesian', vertices: uniformVertices(0, thickness, 21) }];
    state.materials = [
        {
            id: 1,
            name: 'Tungsten',
            d0: 1.1e-7,
            eD: 1.01,
            kS0: 1.0e24,
            eKS: 0.4,
            solubilityLaw: 'sievert',
            thermalConductivity: 173
        }
    ];
    state.subdomains = [
        { id: 1, kind: 'volume', borders: [0, thickness], materialId: 1 },
        { id: 1, kind: 'surface', x: 0 },
        { id: 2, kind: 'surface', x: thickness }
    ];
    state.species = [{ id: 1, name: 'H', mobile: true }];
    state.traps = [{ id: 1, mobileSpeciesId: 1, k0: 1e-13, eK: 0.5, p0: 1e-6, eP: 1.2, n: 1e24, volumeId: 1 }];
    state.sources = [{ id: 1, kind: 'particle', value: 0, volumeId: 1, speciesId: 1 }];
    // A real TDS ramp: 0.1 K/s from the starter temperature over the run.
    state.temperature = [{ id: 1, kind: 'xt', expr: `${temperature} + 0.1 * t`, args: ['t'] }];
    state.settings.transient = true;
    state.settings.finalTime = 3600;
    state.settings.stepsize = { initialValue: 1 };
    state.boundaryConditions = [
        { id: 1, kind: 'fixed-concentration', subdomainId: 1, speciesId: 1, value: 1e20 },
        { id: 2, kind: 'particle-flux', subdomainId: 2, speciesId: 1, value: 0 }
    ];
    state.exports = [
        { id: 1, kind: 'SurfaceFlux', speciesId: 1, surfaceId: 2, filename: 'desorption_flux.csv' },
        { id: 2, kind: 'TotalVolume', speciesId: 1, filename: 'total_volume.csv' }
    ];
    return state;
}

/** Two-layer monoblock permeation: tungsten armour over EUROFER97, Sievert both sides. */
function buildMonoblockPermeation(parameters: FestimProjectTemplateParameters): FestimState {
    const armourMm = numericParameter(parameters, 'armourMm', 0.5, 0.1, 2) / 1000;
    const substrateMm = numericParameter(parameters, 'substrateMm', 1.5, 0.1, 5) / 1000;
    const thickness = armourMm + substrateMm;
    const temperature = numericParameter(parameters, 'temperatureK', 773, 300, 1200);
    const state = baseState('Monoblock permeation — tungsten over EUROFER97');
    const armourVertices = uniformVertices(0, armourMm, 11);
    const substrateVertices = uniformVertices(armourMm, thickness, 21);
    state.mesh = [
        {
            id: 1,
            kind: 'mesh1d',
            coordinateSystem: 'cartesian',
            vertices: [...armourVertices, ...substrateVertices.slice(1)]
        }
    ];
    state.materials = [
        { id: 1, name: 'Tungsten', d0: 1.1e-7, eD: 1.01, kS0: 1.0e24, eKS: 0.4, solubilityLaw: 'sievert', thermalConductivity: 173 },
        { id: 2, name: 'EUROFER97', d0: 4.5e-7, eD: 0.98, kS0: 2.0e24, eKS: 0.35, solubilityLaw: 'sievert', thermalConductivity: 30 }
    ];
    state.subdomains = [
        { id: 1, kind: 'volume', borders: [0, armourMm], materialId: 1 },
        { id: 2, kind: 'volume', borders: [armourMm, thickness], materialId: 2 },
        { id: 1, kind: 'surface', x: 0 },
        { id: 2, kind: 'surface', x: thickness }
    ];
    state.species = [{ id: 1, name: 'H', mobile: true }];
    state.sources = [{ id: 1, kind: 'particle', value: 0, volumeId: 1, speciesId: 1 }];
    state.temperature = [{ id: 1, kind: 'constant', value: temperature }];
    state.settings.transient = true;
    state.settings.finalTime = 3600;
    state.settings.stepsize = { initialValue: 1 };
    state.boundaryConditions = [
        { id: 1, kind: 'sievert', subdomainId: 1, speciesId: 1, s0: 1e24, eS: 0.4, pressure: 1e5 },
        { id: 2, kind: 'particle-flux', subdomainId: 2, speciesId: 1, value: 0 }
    ];
    state.exports = [
        { id: 1, kind: 'TotalVolume', speciesId: 1, volumeId: 1, filename: 'tungsten_total.csv' },
        { id: 2, kind: 'TotalVolume', speciesId: 1, volumeId: 2, filename: 'eurofer_total.csv' }
    ];
    return state;
}

/** ARC-style blanket: PbLi breeder with a cylindrical coordinate system and Henry law. */
function buildArcBlanket(parameters: FestimProjectTemplateParameters): FestimState {
    const innerR = numericParameter(parameters, 'innerRadiusMm', 10, 5, 50) / 1000;
    const outerR = numericParameter(parameters, 'outerRadiusMm', 20, 10, 100) / 1000;
    const temperature = numericParameter(parameters, 'temperatureK', 873, 300, 1500);
    const state = baseState('ARC blanket — PbLi cylinder');
    state.mesh = [
        {
            id: 1,
            kind: 'mesh1d',
            coordinateSystem: 'cylindrical',
            vertices: uniformVertices(innerR, outerR, 21)
        }
    ];
    state.materials = [
        {
            id: 1,
            name: 'PbLi',
            d0: 1.0e-6,
            eD: 1.1,
            kS0: 5.0e23,
            eKS: 0.45,
            solubilityLaw: 'sievert',
            thermalConductivity: 16
        }
    ];
    state.subdomains = [
        { id: 1, kind: 'volume', borders: [innerR, outerR], materialId: 1 },
        { id: 1, kind: 'surface', x: innerR },
        { id: 2, kind: 'surface', x: outerR }
    ];
    state.species = [{ id: 1, name: 'T', mobile: true }];
    state.sources = [
        {
            id: 1,
            kind: 'particle',
            value: 1e18,
            volumeId: 1,
            speciesId: 1
        }
    ];
    state.temperature = [{ id: 1, kind: 'constant', value: temperature }];
    state.settings.transient = true;
    state.settings.finalTime = 3600;
    state.settings.stepsize = { initialValue: 1 };
    state.boundaryConditions = [
        { id: 1, kind: 'sievert', subdomainId: 1, speciesId: 1, s0: 5.0e23, eS: 0.45, pressure: 1e5 },
        { id: 2, kind: 'particle-flux', subdomainId: 2, speciesId: 1, value: 0 }
    ];
    state.exports = [
        { id: 1, kind: 'Profile1D', speciesId: 1, filename: 'profile.csv' },
        { id: 2, kind: 'SpeciesExport', speciesId: 1, filename: 'tritium.vtkhdf', format: 'vtkhdf' }
    ];
    return state;
}

/** Permeator probe: spherical pebble with a Henry-law surface and steady solver settings. */
function buildPermeatorProbe(parameters: FestimProjectTemplateParameters): FestimState {
    const radiusMm = numericParameter(parameters, 'radiusMm', 1, 0.1, 5) / 1000;
    const temperature = numericParameter(parameters, 'temperatureK', 673, 300, 1200);
    const state = baseState('Permeator probe — spherical pebble');
    state.mesh = [
        {
            id: 1,
            kind: 'mesh1d',
            coordinateSystem: 'spherical',
            vertices: uniformVertices(0, radiusMm, 21)
        }
    ];
    state.materials = [
        {
            id: 1,
            name: 'Beryllium',
            d0: 6.5e-7,
            eD: 0.93,
            kS0: 1.0e23,
            eKS: 0.3,
            solubilityLaw: 'henry',
            thermalConductivity: 200
        }
    ];
    state.subdomains = [
        { id: 1, kind: 'volume', borders: [0, radiusMm], materialId: 1 },
        { id: 2, kind: 'surface', x: radiusMm }
    ];
    state.species = [{ id: 1, name: 'H', mobile: true }];
    state.sources = [{ id: 1, kind: 'particle', value: 0, volumeId: 1, speciesId: 1 }];
    state.temperature = [{ id: 1, kind: 'constant', value: temperature }];
    state.settings.transient = false;
    state.settings.stepsize = { initialValue: 1 };
    state.boundaryConditions = [{ id: 1, kind: 'henry', subdomainId: 2, speciesId: 1, h0: 1.0e23, eH: 0.3, pressure: 1e5 }];
    state.exports = [
        { id: 1, kind: 'Profile1D', speciesId: 1, filename: 'profile.csv' },
        { id: 2, kind: 'SpeciesExport', speciesId: 1, filename: 'hydrogen.vtkhdf', format: 'vtkhdf' }
    ];
    return state;
}

/**
 * 3D layered component: bundled tetrahedral slab, tungsten armour over
 * EUROFER97, fixed-concentration front and zero-concentration back.
 */
function buildCadComponent3d(): FestimState {
    const state = baseState('3D layered component — W over EUROFER97');
    state.metadata.description =
        'Bundled 3D slab: 0.5 mm tungsten armour over 1.5 mm EUROFER97. Front fixed concentration, back zero concentration.';
    state.mesh = [
        {
            id: 1,
            kind: 'xdmf',
            name: '3D layered slab',
            coordinateSystem: 'cartesian',
            meshDimension: 3,
            volumeFile: `${CAD_3D_TEMPLATE_MESH_DIRECTORY}/volume.xdmf`,
            facetFile: `${CAD_3D_TEMPLATE_MESH_DIRECTORY}/facet.xdmf`,
            meshName: 'Grid',
            volumeMeshtagsName: 'Grid',
            surfaceMeshtagsName: 'Grid'
        }
    ];
    state.materials = [
        {
            id: 1,
            name: 'Tungsten',
            d0: 1.1e-7,
            eD: 1.01,
            kS0: 1.0e24,
            eKS: 0.4,
            solubilityLaw: 'sievert',
            thermalConductivity: 173
        },
        {
            id: 2,
            name: 'EUROFER97',
            d0: 4.5e-7,
            eD: 0.98,
            kS0: 2.0e24,
            eKS: 0.35,
            solubilityLaw: 'sievert',
            thermalConductivity: 30
        }
    ];
    state.subdomains = [
        { id: 1, kind: 'volume', name: 'armour', materialId: 1 },
        { id: 2, kind: 'volume', name: 'substrate', materialId: 2 },
        { id: 1, kind: 'surface', name: 'front' },
        { id: 2, kind: 'surface', name: 'back' }
    ];
    state.regionLinks = [
        { selector: 'armour', id: 1, kind: 'volume' },
        { selector: 'back', id: 2, kind: 'surface' },
        { selector: 'front', id: 1, kind: 'surface' },
        { selector: 'substrate', id: 2, kind: 'volume' }
    ];
    state.species = [{ id: 1, name: 'H', mobile: true }];
    state.sources = [{ id: 1, kind: 'particle', value: 0, volumeId: 1, speciesId: 1 }];
    state.temperature = [{ id: 1, kind: 'constant', value: 600 }];
    state.settings.transient = false;
    state.settings.stepsize = { initialValue: 1 };
    state.boundaryConditions = [
        { id: 1, kind: 'fixed-concentration', subdomainId: 1, speciesId: 1, value: 1e20 },
        { id: 2, kind: 'fixed-concentration', subdomainId: 2, speciesId: 1, value: 0 }
    ];
    state.exports = [
        { id: 1, kind: 'SpeciesExport', speciesId: 1, filename: 'hydrogen.vtkhdf', format: 'vtkhdf' },
        { id: 2, kind: 'TotalVolume', speciesId: 1, volumeId: 1, filename: 'armour_inventory.csv' },
        { id: 3, kind: 'TotalVolume', speciesId: 1, volumeId: 2, filename: 'substrate_inventory.csv' }
    ];
    return state;
}

/**
 * First-wall tile benchmark: transient outgassing of the bundled 3D
 * W/EUROFER97 slab. A uniform initial concentration with both faces held at
 * zero concentration gives a monotonic armour-inventory decay and a matching
 * front-surface flux series. The diffusion coefficients are scaled benchmark
 * inputs (not material data) so the 20 s window resolves the through-thickness
 * transient on the bundled mesh. The reference curve lives in the extension
 * e2e assets and is checked by the opt-in full-profile benchmark run.
 */
function buildFirstWallBenchmark(): FestimState {
    const state = baseState('First-wall tile benchmark — 3D transient outgassing');
    state.metadata.description =
        'Bundled 3D W/EUROFER97 tile at 873 K: 1e20 H/m3 initial concentration, zero concentration on both faces, 20 s transient with a checked reference inventory curve.';
    state.mesh = [
        {
            id: 1,
            kind: 'xdmf',
            name: '3D layered slab',
            coordinateSystem: 'cartesian',
            meshDimension: 3,
            volumeFile: `${CAD_3D_TEMPLATE_MESH_DIRECTORY}/volume.xdmf`,
            facetFile: `${CAD_3D_TEMPLATE_MESH_DIRECTORY}/facet.xdmf`,
            meshName: 'Grid',
            volumeMeshtagsName: 'Grid',
            surfaceMeshtagsName: 'Grid'
        }
    ];
    state.materials = [
        { id: 1, name: 'Tungsten (benchmark)', d0: 1.0e-6, eD: 0.1 },
        { id: 2, name: 'EUROFER97 (benchmark)', d0: 2.0e-6, eD: 0.12 }
    ];
    state.subdomains = [
        { id: 1, kind: 'volume', name: 'armour', materialId: 1 },
        { id: 2, kind: 'volume', name: 'substrate', materialId: 2 },
        { id: 1, kind: 'surface', name: 'front' },
        { id: 2, kind: 'surface', name: 'back' }
    ];
    state.regionLinks = [
        { selector: 'armour', id: 1, kind: 'volume' },
        { selector: 'back', id: 2, kind: 'surface' },
        { selector: 'front', id: 1, kind: 'surface' },
        { selector: 'substrate', id: 2, kind: 'volume' }
    ];
    state.species = [{ id: 1, name: 'H', mobile: true }];
    state.initialConditions = [
        { id: 1, kind: 'concentration', value: 1e20, volumeId: 1, speciesId: 1 },
        { id: 2, kind: 'concentration', value: 1e20, volumeId: 2, speciesId: 1 }
    ];
    state.temperature = [{ id: 1, kind: 'constant', value: 873 }];
    state.settings.transient = true;
    state.settings.atol = 100;
    state.settings.rtol = 1e-10;
    state.settings.finalTime = 20;
    state.settings.stepsize = { initialValue: 0.5, maxStepsize: 0.5 };
    state.settings.showProgressBar = false;
    state.boundaryConditions = [
        { id: 1, kind: 'fixed-concentration', subdomainId: 1, speciesId: 1, value: 0 },
        { id: 2, kind: 'fixed-concentration', subdomainId: 2, speciesId: 1, value: 0 }
    ];
    state.exports = [
        { id: 1, kind: 'TotalVolume', speciesId: 1, volumeId: 1, filename: 'benchmark_armour_inventory.csv' },
        { id: 2, kind: 'SurfaceFlux', speciesId: 1, surfaceId: 1, filename: 'benchmark_front_flux.csv' }
    ];
    return state;
}

/** Template cards shown in the New Project dialog. */
export const FESTIM_PROJECT_TEMPLATE_DEFINITIONS: ReadonlyArray<Omit<FestimProjectTemplate, 'defaultState'>> = [
    {
        id: 'tds-1d',
        name: '1D TDS',
        description: 'Tungsten wall with hydrogen, one trap, and a transient temperature desorption run.',
        icon: 'codicon codicon-graph-line',
        whatYouGet: ['1D Cartesian mesh over a tungsten wall', 'Hydrogen with one trap', 'Transient desorption flux and inventory exports'],
        parameters: [
            { key: 'thicknessMm', label: 'Wall thickness', unit: 'mm', default: 1, min: 0.1, max: 5, step: 0.1 },
            { key: 'temperatureK', label: 'Temperature', unit: 'K', default: 573, min: 300, max: 1200, step: 1 }
        ],
        requires: 'Needs a Python environment with FESTIM and DOLFINx to run.'
    },
    {
        id: 'monoblock-permeation',
        name: 'Monoblock permeation',
        description: 'Tungsten armour over EUROFER97 with Sievert permeation across two layers.',
        icon: 'codicon codicon-layers',
        whatYouGet: ['Two-layer 1D mesh (armour plus substrate)', 'Per-material inventory exports', 'Sievert inlet and zero-flux outlet'],
        parameters: [
            { key: 'armourMm', label: 'Armour thickness', unit: 'mm', default: 0.5, min: 0.1, max: 2, step: 0.1 },
            { key: 'substrateMm', label: 'Substrate thickness', unit: 'mm', default: 1.5, min: 0.1, max: 5, step: 0.1 },
            { key: 'temperatureK', label: 'Temperature', unit: 'K', default: 773, min: 300, max: 1200, step: 1 }
        ],
        requires: 'Needs a Python environment with FESTIM and DOLFINx to run.'
    },
    {
        id: 'arc-blanket',
        name: 'ARC blanket',
        description: 'PbLi breeder cylinder with tritium generation and cylindrical integration.',
        icon: 'codicon codicon-globe',
        whatYouGet: ['Cylindrical PbLi annulus', 'Uniform tritium generation source', 'Cylindrical profile and VTKHDF field output'],
        parameters: [
            { key: 'innerRadiusMm', label: 'Inner radius', unit: 'mm', default: 10, min: 5, max: 50, step: 1 },
            { key: 'outerRadiusMm', label: 'Outer radius', unit: 'mm', default: 20, min: 10, max: 100, step: 1 },
            { key: 'temperatureK', label: 'Temperature', unit: 'K', default: 873, min: 300, max: 1500, step: 1 }
        ],
        requires: 'Needs a Python environment with FESTIM and DOLFINx to run.'
    },
    {
        id: 'permeator-probe',
        name: 'Permeator probe',
        description: 'Steady spherical pebble permeation with a Henry-law surface.',
        icon: 'codicon codicon-circle-outline',
        whatYouGet: ['Spherical beryllium pebble', 'Henry-law surface pressure', 'Steady profile and VTKHDF field output'],
        parameters: [
            { key: 'radiusMm', label: 'Pebble radius', unit: 'mm', default: 1, min: 0.1, max: 5, step: 0.1 },
            { key: 'temperatureK', label: 'Temperature', unit: 'K', default: 673, min: 300, max: 1200, step: 1 }
        ],
        requires: 'Needs a Python environment with FESTIM and DOLFINx to run.'
    },
    {
        id: 'cad-component-3d',
        name: '3D layered component',
        description: 'Bundled 3D slab (tungsten over EUROFER97) with tagged front and back surfaces.',
        icon: 'codicon codicon-layers',
        whatYouGet: [
            'Bundled tetrahedral mesh with volume/facet tags',
            'Two materials and a fixed-concentration permeation pair',
            'VTKHDF field export that opens in the native viewer'
        ],
        parameters: [],
        requires: 'Needs a Python environment with FESTIM, DOLFINx, and h5py to run.'
    },
    {
        id: 'first-wall-benchmark',
        name: 'First-wall tile benchmark',
        description: 'Bundled 3D W/EUROFER97 tile with a 20 s transient outgassing case and a checked reference inventory curve.',
        icon: 'codicon codicon-pulse',
        badge: 'Benchmark',
        whatYouGet: [
            'Bundled 3D tetrahedral tile (0.5 mm W over 1.5 mm EUROFER97)',
            '20 s transient outgassing at 873 K with scaled diffusion inputs',
            'Armour inventory and front-surface flux CSVs with a reference curve'
        ],
        parameters: [],
        requires: 'Needs a Python environment with FESTIM, DOLFINx, and h5py to run.'
    }
];

/** Return template descriptors with fully built default states. */
export function listFestimProjectTemplates(): FestimProjectTemplate[] {
    return FESTIM_PROJECT_TEMPLATE_DEFINITIONS.map((template) => ({
        ...template,
        defaultState: buildFestimProjectTemplate(template.id)
    }));
}

/** Look up a template definition by id. */
export function getFestimProjectTemplate(id: string): FestimProjectTemplate | undefined {
    const definition = FESTIM_PROJECT_TEMPLATE_DEFINITIONS.find((template) => template.id === id);
    if (!definition) {
        return undefined;
    }
    return { ...definition, defaultState: buildFestimProjectTemplate(definition.id) };
}

/** Build the initial state for a template. Unknown ids fall back to an empty case. */
export function buildFestimProjectTemplate(id: string, parameters: FestimProjectTemplateParameters = {}): FestimState {
    switch (id) {
        case 'tds-1d':
            return buildTds1d(parameters);
        case 'monoblock-permeation':
            return buildMonoblockPermeation(parameters);
        case 'arc-blanket':
            return buildArcBlanket(parameters);
        case 'permeator-probe':
            return buildPermeatorProbe(parameters);
        case 'cad-component-3d':
            return buildCadComponent3d();
        case 'first-wall-benchmark':
            return buildFirstWallBenchmark();
        default:
            return createDefaultFestimState();
    }
}

/** Short one-line summary of what a template will create. */
export function previewFestimProjectTemplate(id: string, parameters: FestimProjectTemplateParameters = {}): string {
    switch (id) {
        case 'tds-1d': {
            const thickness = numericParameter(parameters, 'thicknessMm', 1, 0.1, 5);
            const temperature = numericParameter(parameters, 'temperatureK', 573, 300, 1200);
            return `Tungsten wall · ${thickness} mm · ${temperature} K · H with one trap`;
        }
        case 'monoblock-permeation': {
            const armour = numericParameter(parameters, 'armourMm', 0.5, 0.1, 2);
            const substrate = numericParameter(parameters, 'substrateMm', 1.5, 0.1, 5);
            return `W ${armour} mm over EUROFER97 ${substrate} mm · two-layer permeation`;
        }
        case 'arc-blanket': {
            const inner = numericParameter(parameters, 'innerRadiusMm', 10, 5, 50);
            const outer = numericParameter(parameters, 'outerRadiusMm', 20, 10, 100);
            return `PbLi cylinder · ${inner}–${outer} mm · cylindrical blanket`;
        }
        case 'permeator-probe': {
            const radius = numericParameter(parameters, 'radiusMm', 1, 0.1, 5);
            return `Beryllium pebble · ${radius} mm · steady Henry-law permeation`;
        }
        case 'cad-component-3d':
            return 'W 0.5 mm over EUROFER97 1.5 mm · bundled 3D tetrahedral mesh';
        case 'first-wall-benchmark':
            return '3D W/EUROFER97 tile · 20 s transient · reference inventory curve';
        default:
            return 'Empty FESTIM case';
    }
}

/** Build the default state used by the blank template. */
export function createBlankFestimProjectState(): FestimState {
    return createDefaultFestimState();
}

/** Whether a template state opens already validated. */
export function isTemplateValidated(id: string, parameters: FestimProjectTemplateParameters = {}): boolean {
    return validateFestimState(buildFestimProjectTemplate(id, parameters)).valid;
}
