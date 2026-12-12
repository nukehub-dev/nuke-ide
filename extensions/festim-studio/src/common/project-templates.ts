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
import { formatSignificant } from './units';

/** FESTIM source this template set was ported from (commit-pinned). */
export const FESTIM_TEMPLATE_REF = 'festim-dev/FESTIM@01f90bb2';

/** Numeric/string template parameter values keyed by parameter name. */
export type FestimProjectTemplateParameters = Record<string, number | string | undefined>;

/** Template identifier for the shipped FESTIM starter cases. */
export type FestimProjectTemplateType =
    | 'tds-1d'
    | 'permeation-barrier'
    | 'arc-blanket'
    | 'arc-blanket-sector'
    | 'simple-permeation'
    | 'heat-transfer'
    | 'pumped-interspace'
    | 'advection-diffusion'
    | 'cad-component-3d'
    | 'first-wall-benchmark'
    | 'monoblock-3d'
    | 'microstructure-2d';

/** Workspace-relative directory the 3D layered-slab starter mesh is materialized into. */
export const CAD_3D_TEMPLATE_MESH_DIRECTORY = 'festim-meshes/cad-component-3d';

/** Workspace-relative directory the task 08 monoblock starter mesh is materialized into. */
export const MONOBLOCK_3D_TEMPLATE_MESH_DIRECTORY = 'festim-meshes/monoblock-3d';

/** Workspace-relative directory the ARC V3A blanket-sector starter mesh is materialized into. */
export const ARC_BLANKET_SECTOR_TEMPLATE_MESH_DIRECTORY = 'festim-meshes/arc-blanket-sector';

/** Workspace-relative directory the 2D unit-square starter mesh is materialized into. */
export const UNIT_SQUARE_2D_TEMPLATE_MESH_DIRECTORY = 'festim-meshes/unit-square-2d';

/** Workspace-relative directory the 2D Voronoi microstructure starter mesh is materialized into. */
export const MICROSTRUCTURE_2D_TEMPLATE_MESH_DIRECTORY = 'festim-meshes/microstructure-2d';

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

/** Workspace directory for a template's bundled mesh, or undefined when it has none. */
export function templateMeshDirectory(id: string): string | undefined {
    if (id === 'monoblock-3d') {
        return MONOBLOCK_3D_TEMPLATE_MESH_DIRECTORY;
    }
    if (id === 'arc-blanket-sector') {
        return ARC_BLANKET_SECTOR_TEMPLATE_MESH_DIRECTORY;
    }
    if (id === 'cad-component-3d' || id === 'first-wall-benchmark') {
        return CAD_3D_TEMPLATE_MESH_DIRECTORY;
    }
    if (id === 'heat-transfer' || id === 'advection-diffusion') {
        return UNIT_SQUARE_2D_TEMPLATE_MESH_DIRECTORY;
    }
    if (id === 'microstructure-2d') {
        return MICROSTRUCTURE_2D_TEMPLATE_MESH_DIRECTORY;
    }
    return undefined;
}

/** Whether a template materializes a bundled mesh on creation. */
export function templateRequiresBundledMesh(id: string): boolean {
    return templateMeshDirectory(id) !== undefined;
}

/** Clamp a numeric parameter to a safe range. */
function numericParameter(parameters: FestimProjectTemplateParameters, key: string, fallback: number, min: number, max: number): number {
    const value = Number(parameters[key]);
    const selected = Number.isFinite(value) ? value : fallback;
    return Math.min(Math.max(selected, min), max);
}

/**
 * Format a preview parameter with the shared significant-digit style
 * (plain decimals in the mid-range, trimmed scientific notation outside
 * it). Display-only: builders keep the exact clamped numeric values.
 */
function formatPreviewValue(value: number): string {
    return formatSignificant(value);
}

/** Prefix a unit-scale factor only when the parameter differs from its default. */
function scaledExpression(scale: number, expression: string): string {
    return scale === 1 ? expression : `${scale} * (${expression})`;
}

/** Uniform vertices between min and max (inclusive), bounded to at least two points. */
function uniformVertices(min: number, max: number, count: number): number[] {
    const n = Math.max(2, Math.min(2000, Math.floor(count) || 2));
    const vertices: number[] = [];
    for (let index = 0; index < n; index += 1) {
        vertices.push(min + ((max - min) * index) / (n - 1));
    }
    // Pin the endpoints so a subdomain border compares equal to the last
    // vertex (FESTIM's 1D border check uses exact comparisons).
    vertices[0] = min;
    vertices[n - 1] = max;
    return vertices;
}

/**
 * Concatenate uniform vertex blocks into one sorted 1D vertex list. The shared
 * endpoint between adjacent blocks appears once, so the list stays strictly
 * increasing and the block borders are actual mesh vertices.
 */
function concatenatedVertexBlocks(blocks: ReadonlyArray<readonly [number, number]>, pointsPerBlock: number): number[] {
    const vertices: number[] = [];
    for (const [min, max] of blocks) {
        const block = uniformVertices(min, max, pointsPerBlock);
        vertices.push(...(vertices.length === 0 ? block : block.slice(1)));
    }
    return vertices;
}

/** Concatenate uniform blocks with per-block point counts (shared endpoints appear once). */
function gradedVertices(blocks: ReadonlyArray<readonly [number, number, number]>): number[] {
    const vertices: number[] = [];
    for (const [min, max, count] of blocks) {
        if (!(max > min)) {
            continue;
        }
        const block = uniformVertices(min, max, count);
        vertices.push(...(vertices.length === 0 ? block : block.slice(1)));
    }
    return vertices;
}

/** Avogadro constant (1/mol). */
const AVOGADRO = 6.02214076e23;

/**
 * Tungsten atom density on the workshop's mol/m3 basis (6.3e28 atoms/m3
 * divided by Avogadro): trap densities, capture prefactors, and the implant
 * flux share this basis, so the TDS case stays dimensionally self-consistent.
 */
const TDS_W_ATOM_DENSITY = 6.3e28 / AVOGADRO;

/** Workshop trap-site fractions of the tungsten atom density. */
const TDS_TRAP1_FRACTION = 1.3e-3;
const TDS_TRAP2_FRACTION = 4e-4;

/** Lattice step used by the workshop capture prefactor (m). */
const TDS_LATTICE_STEP = 1.1e-10;

/** Nearest-neighbour site count used by the workshop capture prefactor. */
const TDS_CAPTURE_SITES = 6;

/**
 * Arrhenius trap-capture prefactor `k_0 = D_0 / (a^2 * 6 * N_W)` from the
 * workshop capture model (m3/s); `E_k` is the tungsten diffusion barrier.
 */
const TDS_TRAP_K0 = 4.1e-7 / (TDS_LATTICE_STEP ** 2 * TDS_CAPTURE_SITES * TDS_W_ATOM_DENSITY);

/** Workshop incident hydrogen flux `2.5e19 / N_A` (mol/m2/s). */
const TDS_INCIDENT_FLUX = 2.5e19 / AVOGADRO;

/** Gaussian implantation range and straggling (m). */
const TDS_IMPLANT_RANGE = 4.5e-9;
const TDS_IMPLANT_WIDTH = 2.5e-9;

/** Implant hold before the ramp starts (s) and the ramp window captured by the run (s). */
const TDS_HOLD_SECONDS = 50;
const TDS_RAMP_WINDOW_SECONDS = 50;

/**
 * Graded 1D blocks for the TDS wall: a 30 nm surface block resolving the
 * implantation peak, a 3 µm transition block, and a bulk block to the
 * parameterized thickness. Defaults give 698 vertices over 20 µm.
 */
const TDS_MESH_BLOCKS: ReadonlyArray<readonly [number, number, number]> = [
    [0, 30e-9, 200],
    [30e-9, 3e-6, 300],
    [3e-6, 20e-6, 200]
];

/** Graded TDS vertices with the bulk block stretched to the requested thickness. */
function tdsVertices(thickness: number): number[] {
    const surfaceBlockEnd = Math.min(TDS_MESH_BLOCKS[0][1], thickness);
    const transitionBlockEnd = Math.min(TDS_MESH_BLOCKS[1][1], thickness);
    const blocks: Array<readonly [number, number, number]> = [
        [0, surfaceBlockEnd, TDS_MESH_BLOCKS[0][2]],
        [surfaceBlockEnd, transitionBlockEnd, TDS_MESH_BLOCKS[1][2]],
        [transitionBlockEnd, thickness, TDS_MESH_BLOCKS[2][2]]
    ];
    return gradedVertices(blocks);
}

/** Base state with stable timestamps and the schema default settings. */
function baseState(name: string): FestimState {
    const state = createDefaultFestimState();
    const now = new Date().toISOString();
    state.metadata = { version: FESTIM_STATE_SCHEMA_VERSION, name, created: now, modified: now };
    return state;
}

/**
 * One transient 1D TDS case: a 20 µm tungsten wall with two traps. The
 * workshop case couples mobile H and two immobile trapped species through two
 * Arrhenius trapping/detrapping reactions whose implicit empty-trap species
 * close the site balance. A Gaussian implantation source is active for the
 * implant window, then an 8 K/s ramp desorbs the trapped inventory. The two
 * surface fluxes, the three inventories, and the three milestone profiles are
 * the teaching outputs. Values come from the FESTIM workshop TDS notebook.
 */
function buildTds1d(parameters: FestimProjectTemplateParameters): FestimState {
    const thicknessUm = numericParameter(parameters, 'thicknessUm', 20, 5, 100);
    const thickness = thicknessUm / 1e6;
    // Keep the former `temperatureK` picker key working; it now sets the
    // implant temperature that anchors the ramp.
    const legacyTemperature = numericParameter(parameters, 'temperatureK', 300, 300, 800);
    const implantTemperature = numericParameter(parameters, 'implantTemperatureK', legacyTemperature, 300, 800);
    const rampRate = numericParameter(parameters, 'rampRateKPerS', 8, 0.1, 50);
    const implantTime = numericParameter(parameters, 'implantTimeS', 400, 10, 2000);
    const startTds = implantTime + TDS_HOLD_SECONDS;
    const finalTime = startTds + TDS_RAMP_WINDOW_SECONDS;
    const state = baseState('1D TDS — tungsten with two traps');
    state.metadata.description =
        'FESTIM workshop TDS case: 20 µm tungsten, two traps with Arrhenius trapping/detrapping, Gaussian implantation, and an 8 K/s ramp.';
    state.mesh = [
        {
            id: 1,
            kind: 'mesh1d',
            coordinateSystem: 'cartesian',
            meshDimension: 1,
            vertices: tdsVertices(thickness)
        }
    ];
    state.materials = [{ id: 1, name: 'Tungsten', d0: 4.1e-7, eD: 0.39 }];
    state.subdomains = [
        { id: 1, kind: 'volume', borders: [0, thickness], materialId: 1 },
        { id: 1, kind: 'surface', x: 0 },
        { id: 2, kind: 'surface', x: thickness }
    ];
    state.species = [
        { id: 1, name: 'H', mobile: true },
        { id: 2, name: 'trapped_H1', mobile: false },
        { id: 3, name: 'trapped_H2', mobile: false }
    ];
    // Implicit species live in their own id namespace; 4/5 keep the reaction
    // reactant ids distinct from the solved species ids 1-3.
    state.implicitSpecies = [
        { id: 4, name: 'empty_trap1', n: TDS_TRAP1_FRACTION * TDS_W_ATOM_DENSITY, others: [2] },
        { id: 5, name: 'empty_trap2', n: TDS_TRAP2_FRACTION * TDS_W_ATOM_DENSITY, others: [3] }
    ];
    state.reactions = [
        {
            id: 1,
            kind: 'arrhenius',
            name: 'trapping_reaction_1',
            reactants: [1, 4],
            products: [2],
            volumeId: 1,
            k0: TDS_TRAP_K0,
            eK: 0.39,
            p0: 1e13,
            eP: 0.87
        },
        {
            id: 2,
            kind: 'arrhenius',
            name: 'trapping_reaction_2',
            reactants: [1, 5],
            products: [3],
            volumeId: 1,
            k0: TDS_TRAP_K0,
            eK: 0.39,
            p0: 1e13,
            eP: 1.0
        }
    ];
    const sourceExpr =
        `ufl.conditional(t <= ${implantTime}, ${TDS_INCIDENT_FLUX}, 0)` +
        ` * (1 / (${TDS_IMPLANT_WIDTH} * ufl.sqrt(2 * ufl.pi)))` +
        ` * ufl.exp(-0.5 * ((x[0] - ${TDS_IMPLANT_RANGE}) / ${TDS_IMPLANT_WIDTH}) ** 2)`;
    state.sources = [
        {
            id: 1,
            kind: 'particle',
            name: 'implantation',
            volumeId: 1,
            speciesId: 1,
            value: { kind: 'callable', args: ['x', 't'], expr: sourceExpr }
        }
    ];
    state.initialConditions = [1, 2, 3].map((speciesId) => ({
        id: speciesId,
        kind: 'concentration' as const,
        volumeId: 1,
        speciesId,
        value: 0
    }));
    state.temperature = [
        {
            id: 1,
            kind: 'expression',
            args: ['t'],
            expr: `${implantTemperature} if t <= ${startTds} else ${implantTemperature} + ${rampRate} * (t - ${startTds})`
        }
    ];
    state.settings.transient = true;
    state.settings.finalTime = finalTime;
    state.settings.atol = 1e-10;
    state.settings.rtol = 1e-10;
    state.settings.stepsize = {
        initialValue: 0.5,
        growthFactor: 1.1,
        cutbackFactor: 0.9,
        targetNbIterations: 4,
        maxStepsize: 0.5,
        milestones: [implantTime, startTds, finalTime]
    };
    state.boundaryConditions = [
        { id: 1, kind: 'fixed-concentration', subdomainId: 1, speciesId: 1, value: 0 },
        { id: 2, kind: 'fixed-concentration', subdomainId: 2, speciesId: 1, value: 0 }
    ];
    const profileTimes = [implantTime, startTds, finalTime];
    state.exports = [
        { id: 1, kind: 'TotalVolume', speciesId: 1, volumeId: 1, filename: 'mobile_H_inventory.csv' },
        { id: 2, kind: 'TotalVolume', speciesId: 2, volumeId: 1, filename: 'trapped_H1_inventory.csv' },
        { id: 3, kind: 'TotalVolume', speciesId: 3, volumeId: 1, filename: 'trapped_H2_inventory.csv' },
        { id: 4, kind: 'SurfaceFlux', speciesId: 1, surfaceId: 1, filename: 'left_flux.csv' },
        { id: 5, kind: 'SurfaceFlux', speciesId: 1, surfaceId: 2, filename: 'right_flux.csv' },
        { id: 6, kind: 'Profile1D', speciesId: 1, subdomainId: 1, times: profileTimes },
        { id: 7, kind: 'Profile1D', speciesId: 2, subdomainId: 1, times: profileTimes },
        { id: 8, kind: 'Profile1D', speciesId: 3, subdomainId: 1, times: profileTimes }
    ];
    return state;
}

/**
 * 1D permeation barrier: a 1 µm barrier, 3 mm tungsten substrate, and a second
 * 1 µm barrier, coupled by two LTE interfaces. The mesh uses the existing
 * Mesh1D vertices path with the block borders as actual vertices; FESTIM derives
 * the interface facet tags from the two coupled volume subdomains, so the ids
 * stay in the facet namespace alongside the two surfaces. The workshop uses 50
 * points per block (148 vertices, 147 cells), which resolves the barrier without
 * making the transient run heavy.
 */
function buildPermeationBarrier(parameters: FestimProjectTemplateParameters): FestimState {
    const barrierThickness = numericParameter(parameters, 'barrierThicknessUm', 1, 0.1, 10) / 1e6;
    const substrateThickness = numericParameter(parameters, 'substrateThicknessMm', 3, 0.1, 10) / 1000;
    const temperature = numericParameter(parameters, 'temperatureK', 600, 300, 1200);
    const pressure = numericParameter(parameters, 'pressurePa', 100, 1, 1e6);
    const penaltyExponent = numericParameter(parameters, 'penaltyExponent', 10, 6, 20);
    const substrateStart = barrierThickness;
    const substrateEnd = barrierThickness + substrateThickness;
    const totalThickness = substrateEnd + barrierThickness;
    const state = baseState('Permeation barrier — 1D multilayer');
    state.metadata.description =
        'FESTIM workshop permeation-barrier case: barrier/tungsten/barrier, two LTE interfaces, Sieverts upstream, zero downstream, and a transient 8e5 s permeation-reduction run.';
    state.mesh = [
        {
            id: 1,
            kind: 'mesh1d',
            coordinateSystem: 'cartesian',
            meshDimension: 1,
            vertices: concatenatedVertexBlocks(
                [
                    [0, substrateStart],
                    [substrateStart, substrateEnd],
                    [substrateEnd, totalThickness]
                ],
                50
            )
        }
    ];
    state.materials = [
        {
            id: 1,
            name: 'Barrier',
            d0: 1e-8,
            eD: 0.39,
            kS0: 1e22,
            eKS: 1.04,
            solubilityLaw: 'sievert'
        },
        {
            id: 2,
            name: 'Tungsten',
            d0: 4.1e-7,
            eD: 0.39,
            kS0: 1.87e24,
            eKS: 1.04,
            solubilityLaw: 'sievert'
        }
    ];
    state.subdomains = [
        { id: 1, kind: 'volume', name: 'barrier_left', borders: [0, substrateStart], materialId: 1 },
        { id: 2, kind: 'volume', name: 'tungsten', borders: [substrateStart, substrateEnd], materialId: 2 },
        { id: 3, kind: 'volume', name: 'barrier_right', borders: [substrateEnd, totalThickness], materialId: 1 },
        // Surfaces and interfaces share the facet namespace; 5/6 keep the
        // workshop interface ids 3/4 free and avoid colliding with volume ids.
        { id: 5, kind: 'surface', name: 'upstream', x: 0 },
        { id: 6, kind: 'surface', name: 'downstream', x: totalThickness }
    ];
    state.species = [{ id: 1, name: 'H', mobile: true, subdomains: [1, 2, 3] }];
    state.initialConditions = [1, 2, 3].map((volumeId) => ({
        id: volumeId,
        kind: 'concentration' as const,
        volumeId,
        speciesId: 1,
        value: 0
    }));
    state.temperature = [{ id: 1, kind: 'constant', value: temperature }];
    state.problemKind = 'discontinuous';
    state.discontinuousProblem = [{ id: 1, name: 'Barrier interfaces' }];
    state.interfaces = [
        {
            id: 3,
            name: 'barrier_left_tungsten',
            subdomains: [1, 2],
            mode: 'lte',
            method: 'penalty',
            penaltyTerm: 10 ** penaltyExponent
        },
        {
            id: 4,
            name: 'tungsten_barrier_right',
            subdomains: [2, 3],
            mode: 'lte',
            method: 'penalty',
            penaltyTerm: 10 ** penaltyExponent
        }
    ];
    state.settings.transient = true;
    state.settings.finalTime = 8e5;
    state.settings.atol = 1;
    state.settings.rtol = 1e-9;
    state.settings.maxIterations = 10;
    state.settings.stepsize = {
        initialValue: 5,
        growthFactor: 1.1,
        cutbackFactor: 0.9,
        targetNbIterations: 4,
        milestones: [100, 17000, 8e5]
    };
    state.boundaryConditions = [
        { id: 1, kind: 'sievert', subdomainId: 5, speciesId: 1, s0: 1e22, eS: 1.04, pressure },
        { id: 2, kind: 'fixed-concentration', subdomainId: 6, speciesId: 1, value: 0 }
    ];
    state.exports = [
        { id: 1, kind: 'SurfaceFlux', speciesId: 1, surfaceId: 6, filename: 'permeation_flux.csv' },
        { id: 2, kind: 'SpeciesExport', speciesId: 1, subdomainId: 1, filename: 'hydrogen_barrier_left.vtkhdf', format: 'vtkhdf' },
        { id: 3, kind: 'SpeciesExport', speciesId: 1, subdomainId: 2, filename: 'hydrogen_tungsten.vtkhdf', format: 'vtkhdf' },
        { id: 4, kind: 'SpeciesExport', speciesId: 1, subdomainId: 3, filename: 'hydrogen_barrier_right.vtkhdf', format: 'vtkhdf' },
        {
            id: 5,
            kind: 'Profile1D',
            speciesId: 1,
            subdomainId: 1,
            times: [100, 17000, 8e5],
            filename: 'profile_barrier_left.csv'
        },
        { id: 6, kind: 'Profile1D', speciesId: 1, subdomainId: 2, times: [100, 17000, 8e5], filename: 'profile_tungsten.csv' },
        { id: 7, kind: 'Profile1D', speciesId: 1, subdomainId: 3, times: [100, 17000, 8e5], filename: 'profile_barrier_right.csv' }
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

/**
 * ARC V3A blanket sector: the Paramak 10-degree FLiBe blanket mesh with a
 * transient tritium source and zero concentration on the plasma-facing and
 * outer surfaces. The two wedge cut planes are sector symmetry planes and
 * carry no condition (no-flux). This is the 3D geometry starter; the 1D
 * cylindrical `arc-blanket` remains the fast screen.
 */
function buildArcBlanketSector(parameters: FestimProjectTemplateParameters): FestimState {
    const temperature = numericParameter(parameters, 'temperatureK', 900, 300, 1500);
    const finalTime = numericParameter(parameters, 'finalTimeS', 1800, 60, 7200);
    const sourceScale = numericParameter(parameters, 'sourceScale', 1e18, 1e15, 1e22);
    const state = baseState('ARC blanket sector — 3D');
    state.metadata.description =
        'ARC V3A 10-degree FLiBe blanket sector: bundled 3D mesh, transient tritium source, zero concentration on the plasma-facing and outer surfaces (wedge cuts no-flux), and VTKHDF time-series output.';
    state.mesh = [
        {
            id: 1,
            kind: 'xdmf',
            name: 'ARC V3A blanket sector',
            coordinateSystem: 'cartesian',
            meshDimension: 3,
            volumeFile: `${ARC_BLANKET_SECTOR_TEMPLATE_MESH_DIRECTORY}/volume.xdmf`,
            facetFile: `${ARC_BLANKET_SECTOR_TEMPLATE_MESH_DIRECTORY}/facet.xdmf`,
            meshName: 'Grid',
            volumeMeshtagsName: 'Grid',
            surfaceMeshtagsName: 'Grid'
        }
    ];
    state.materials = [
        {
            id: 1,
            name: 'FLiBe',
            d0: 6.75e-6,
            eD: 0.615,
            thermalConductivity: 1.0
        }
    ];
    state.subdomains = [
        { id: 1, kind: 'volume', name: 'FLiBe blanket', materialId: 1 },
        { id: 1, kind: 'surface', name: 'plasma-facing' },
        { id: 2, kind: 'surface', name: 'wedge cuts' },
        { id: 3, kind: 'surface', name: 'outer' }
    ];
    state.species = [{ id: 1, name: 'T', mobile: true }];
    state.initialConditions = [{ id: 1, kind: 'concentration', volumeId: 1, speciesId: 1, value: 0 }];
    state.temperature = [{ id: 1, kind: 'constant', value: temperature }];
    state.sources = [{ id: 1, kind: 'particle', value: sourceScale, volumeId: 1, speciesId: 1 }];
    state.settings.transient = true;
    state.settings.finalTime = finalTime;
    state.settings.stepsize = {
        initialValue: 1,
        growthFactor: 1.15,
        cutbackFactor: 0.85,
        targetNbIterations: 4,
        maxStepsize: 30
    };
    // Zero concentration on the plasma-facing and outer surfaces only: the
    // wedge cuts (surface 2) are sector symmetry planes and stay no-flux.
    state.boundaryConditions = [
        { id: 1, kind: 'fixed-concentration', subdomainId: 1, speciesId: 1, value: 0 },
        { id: 2, kind: 'fixed-concentration', subdomainId: 3, speciesId: 1, value: 0 }
    ];
    state.exports = [
        { id: 1, kind: 'SpeciesExport', speciesId: 1, filename: 'tritium.vtkhdf', format: 'vtkhdf' },
        { id: 2, kind: 'TotalVolume', speciesId: 1, volumeId: 1, filename: 'inventory.csv' },
        { id: 3, kind: 'SurfaceFlux', speciesId: 1, surfaceId: 1, filename: 'plasma_flux.csv' },
        { id: 4, kind: 'SurfaceFlux', speciesId: 1, surfaceId: 3, filename: 'outer_flux.csv' }
    ];
    return state;
}

/**
 * Simple permeation: 1D tungsten slab with a Sieverts upstream and a zero
 * downstream concentration, solved transiently and exporting the downstream
 * permeation flux for comparison with the workshop analytical solution.
 */
function buildSimplePermeation(parameters: FestimProjectTemplateParameters): FestimState {
    const thicknessUm = numericParameter(parameters, 'thicknessUm', 300, 10, 1000);
    const thickness = thicknessUm / 1e6;
    const temperature = numericParameter(parameters, 'temperatureK', 500, 300, 1200);
    const pressure = numericParameter(parameters, 'pressurePa', 100, 1, 1e6);
    const state = baseState('Simple permeation — 1D slab');
    state.metadata.description =
        'Workshop simple permeation: 1D tungsten slab with a Sieverts upstream, zero downstream, and a 100 s transient flux.';
    state.mesh = [
        {
            id: 1,
            kind: 'mesh1d',
            coordinateSystem: 'cartesian',
            meshDimension: 1,
            vertices: uniformVertices(0, thickness, 201)
        }
    ];
    state.materials = [{ id: 1, name: 'Tungsten', d0: 1.9e-7, eD: 0.2 }];
    state.subdomains = [
        { id: 1, kind: 'volume', borders: [0, thickness], materialId: 1 },
        { id: 1, kind: 'surface', x: 0 },
        { id: 2, kind: 'surface', x: thickness }
    ];
    state.species = [{ id: 1, name: 'H', mobile: true }];
    state.initialConditions = [{ id: 1, kind: 'concentration', volumeId: 1, speciesId: 1, value: 0 }];
    state.temperature = [{ id: 1, kind: 'constant', value: temperature }];
    state.settings.transient = true;
    state.settings.finalTime = 100;
    state.settings.atol = 1e-2;
    state.settings.rtol = 1e-10;
    state.settings.maxIterations = 10;
    state.settings.stepsize = { initialValue: 0.05 };
    state.boundaryConditions = [
        { id: 1, kind: 'sievert', subdomainId: 1, speciesId: 1, s0: 4.02e21, eS: 1.04, pressure },
        { id: 2, kind: 'fixed-concentration', subdomainId: 2, speciesId: 1, value: 0 }
    ];
    state.exports = [{ id: 1, kind: 'SurfaceFlux', speciesId: 1, surfaceId: 2, filename: 'permeation_flux.csv' }];
    return state;
}

/**
 * 2D heat transfer: steady conduction on the bundled unit square with a
 * spatially varying volumetric source, a fixed-temperature left side, a
 * convective top/bottom pair, and an incoming heat flux on the right. The
 * material keeps the workshop diffusion values for parity, but the heat
 * problem is the only solved physics.
 */
function buildHeatTransfer(parameters: FestimProjectTemplateParameters): FestimState {
    const sourceScale = numericParameter(parameters, 'sourceScale', 1, 0.1, 10);
    const coldSideK = numericParameter(parameters, 'coldSideK', 350, 250, 800);
    const hScale = numericParameter(parameters, 'hScale', 100, 1, 1000);
    const state = baseState('2D heat transfer — unit square');
    state.metadata.description =
        '2D steady conduction on the bundled unit square: volumetric heat source, fixed-temperature left side, convective top/bottom, and incoming heat flux on the right.';
    state.mesh = [
        {
            id: 1,
            kind: 'xdmf',
            name: '2D unit square',
            coordinateSystem: 'cartesian',
            meshDimension: 2,
            volumeFile: `${UNIT_SQUARE_2D_TEMPLATE_MESH_DIRECTORY}/volume.xdmf`,
            facetFile: `${UNIT_SQUARE_2D_TEMPLATE_MESH_DIRECTORY}/facet.xdmf`,
            meshName: 'Grid',
            volumeMeshtagsName: 'Grid',
            surfaceMeshtagsName: 'Grid'
        }
    ];
    state.materials = [
        {
            id: 1,
            name: 'Steel-like',
            d0: 4.1e-7,
            eD: 0.39,
            thermalConductivity: { kind: 'callable', args: ['T'], expr: '3 + 0.1 * T' }
        }
    ];
    state.subdomains = [
        { id: 1, kind: 'volume', name: 'domain', materialId: 1 },
        { id: 1, kind: 'surface', name: 'bottom' },
        { id: 2, kind: 'surface', name: 'top' },
        { id: 3, kind: 'surface', name: 'left' },
        { id: 4, kind: 'surface', name: 'right' }
    ];
    state.sources = [
        {
            id: 1,
            kind: 'heat',
            name: 'heat',
            volumeId: 1,
            value: { kind: 'callable', args: ['x'], expr: scaledExpression(sourceScale, '1 + 0.1 * x[0]') }
        }
    ];
    const convectiveFlux = `(${hScale} * x[0]) * (300 + 3 * x[1] - T)`;
    state.boundaryConditions = [
        {
            id: 1,
            kind: 'fixed-temperature',
            subdomainId: 3,
            value: { kind: 'callable', args: ['x'], expr: `${coldSideK} + 20 * ufl.cos(x[0]) * ufl.sin(x[1])` }
        },
        { id: 2, kind: 'heat-flux', subdomainId: 1, value: { kind: 'callable', args: ['x', 'T'], expr: convectiveFlux } },
        { id: 3, kind: 'heat-flux', subdomainId: 2, value: { kind: 'callable', args: ['x', 'T'], expr: convectiveFlux } },
        {
            id: 4,
            kind: 'heat-flux',
            subdomainId: 4,
            value: { kind: 'callable', args: ['x'], expr: '10 + 3 * ufl.cos(x[0]) + ufl.sin(x[1])' }
        }
    ];
    state.heatProblem = [
        {
            id: 1,
            name: 'Steady conduction',
            transient: false,
            handoff: false,
            settings: {
                ...state.settings,
                transient: false,
                atol: 1e-9,
                rtol: 1e-9,
                maxIterations: 10,
                elementDegree: 1
            }
        }
    ];
    state.exports = [{ id: 1, kind: 'TemperatureExport', filename: 'temperature.vtkhdf', format: 'vtkhdf' }];
    return state;
}

/**
 * 2D advection-diffusion: a mobile H species on the bundled unit square with a
 * fixed-concentration inlet on the left, zero-concentration top/bottom, and an
 * outflow on the right. The default velocity is the workshop's parabolic
 * channel profile `-4 u y (y - 1)` with the centerline speed `u` from the
 * template parameter; both generators interpolate the components into a
 * `fem.Function` on the model mesh. The constant profile remains available
 * through the Drift tab's time-callable/vector-literal path.
 */
function buildAdvectionDiffusion(parameters: FestimProjectTemplateParameters): FestimState {
    const velocityMmPerS = numericParameter(parameters, 'velocityMmPerS', 1, 0, 100);
    const temperature = numericParameter(parameters, 'temperatureK', 500, 300, 1200);
    const velocity = velocityMmPerS * 1e-3;
    const state = baseState('2D advection-diffusion — unit square');
    state.metadata.description =
        '2D unit-square transport with the parabolic channel velocity, a fixed-concentration inlet, zero top/bottom boundaries, and an outflow on the right.';
    state.mesh = [
        {
            id: 1,
            kind: 'xdmf',
            name: '2D unit square',
            coordinateSystem: 'cartesian',
            meshDimension: 2,
            volumeFile: `${UNIT_SQUARE_2D_TEMPLATE_MESH_DIRECTORY}/volume.xdmf`,
            facetFile: `${UNIT_SQUARE_2D_TEMPLATE_MESH_DIRECTORY}/facet.xdmf`,
            meshName: 'Grid',
            volumeMeshtagsName: 'Grid',
            surfaceMeshtagsName: 'Grid'
        }
    ];
    state.materials = [
        {
            id: 1,
            name: 'Diffusion medium',
            d0: 1,
            eD: 0
        }
    ];
    state.subdomains = [
        { id: 1, kind: 'volume', name: 'domain', materialId: 1 },
        { id: 1, kind: 'surface', name: 'bottom' },
        { id: 2, kind: 'surface', name: 'top' },
        { id: 3, kind: 'surface', name: 'left' },
        { id: 4, kind: 'surface', name: 'right' }
    ];
    state.species = [{ id: 1, name: 'H', mobile: true }];
    state.temperature = [{ id: 1, kind: 'constant', value: temperature }];
    state.settings.transient = false;
    state.settings.atol = 1e-10;
    state.settings.rtol = 1e-10;
    state.driftTerms = [
        {
            id: 1,
            kind: 'advection',
            name: 'parabolic channel velocity',
            speciesId: 1,
            subdomainId: 1,
            velocity: {
                kind: 'expression',
                args: ['x'],
                components: [`-4 * ${velocity} * x[1] * (x[1] - 1)`, '0.0']
            },
            velocityMagnitude: velocity
        }
    ];
    state.boundaryConditions = [
        { id: 1, kind: 'fixed-concentration', subdomainId: 1, speciesId: 1, value: 0 },
        { id: 2, kind: 'fixed-concentration', subdomainId: 2, speciesId: 1, value: 0 },
        { id: 3, kind: 'fixed-concentration', subdomainId: 3, speciesId: 1, value: 1 },
        { id: 4, kind: 'outflow', subdomainId: 4, speciesId: 1 }
    ];
    state.exports = [{ id: 1, kind: 'SpeciesExport', speciesId: 1, filename: 'hydrogen.vtkhdf', format: 'vtkhdf' }];
    return state;
}

/**
 * 2D Voronoi microstructure: six grains separated by a grain-boundary channel
 * on the bundled nuke-cad mesh. Both groups are volume materials — the grain
 * boundary is a separate material, not an `F.Interface` — so the concentration
 * stays continuous across the shared conforming boundary. The Arrhenius pair is
 * a clearly labelled placeholder teaching input, not material data.
 */
function buildMicrostructure2d(): FestimState {
    const state = baseState('Microstructure 2D — grains and grain boundaries');
    state.metadata.description =
        'Bundled 6-grain Voronoi microstructure with grain and grain-boundary materials (placeholder D0/ED), one mobile H species, and fixed concentrations 0 left / 1 right at steady state.';
    state.mesh = [
        {
            id: 1,
            kind: 'xdmf',
            name: '2D Voronoi microstructure',
            coordinateSystem: 'cartesian',
            meshDimension: 2,
            volumeFile: `${MICROSTRUCTURE_2D_TEMPLATE_MESH_DIRECTORY}/volume.xdmf`,
            facetFile: `${MICROSTRUCTURE_2D_TEMPLATE_MESH_DIRECTORY}/facet.xdmf`,
            meshName: 'Grid',
            volumeMeshtagsName: 'Grid',
            surfaceMeshtagsName: 'Grid'
        }
    ];
    state.materials = [
        // Clearly labelled placeholders for the teaching case, not material data.
        { id: 1, name: 'grain', d0: 1e-7, eD: 0.5 },
        { id: 2, name: 'grain boundary', d0: 1e-6, eD: 0.4 }
    ];
    state.subdomains = [
        { id: 1, kind: 'volume', name: 'grain', materialId: 1 },
        { id: 2, kind: 'volume', name: 'grain_boundary', materialId: 2 },
        { id: 1, kind: 'surface', name: 'left' },
        { id: 2, kind: 'surface', name: 'right' }
    ];
    state.regionLinks = [
        { selector: 'grain', id: 1, kind: 'volume', materialId: 1 },
        { selector: 'grain_boundary', id: 2, kind: 'volume', materialId: 2 },
        { selector: 'left', id: 1, kind: 'surface' },
        { selector: 'right', id: 2, kind: 'surface' }
    ];
    state.species = [{ id: 1, name: 'H', mobile: true }];
    state.temperature = [{ id: 1, kind: 'constant', value: 500 }];
    state.settings.transient = false;
    state.settings.atol = 1e-10;
    state.settings.rtol = 1e-10;
    state.boundaryConditions = [
        { id: 1, kind: 'fixed-concentration', subdomainId: 1, speciesId: 1, value: 0 },
        { id: 2, kind: 'fixed-concentration', subdomainId: 2, speciesId: 1, value: 1 }
    ];
    state.exports = [
        { id: 1, kind: 'SpeciesExport', speciesId: 1, filename: 'hydrogen.vtkhdf', format: 'vtkhdf' },
        { id: 2, kind: 'TotalVolume', speciesId: 1, volumeId: 1, filename: 'grain_inventory.csv' },
        { id: 3, kind: 'TotalVolume', speciesId: 1, volumeId: 2, filename: 'grain_boundary_inventory.csv' }
    ];
    return state;
}

/**
 * Pumped interspace: two disconnected 1D tungsten membranes separated by an H2
 * gas gap. Hydrogen diffuses in both membranes, the inner surfaces exchange H
 * with the live H2 enclosure through surface-reaction boundary conditions, and
 * a pump opening removes gas from the enclosure. Setting the pumping speed to
 * zero leaves the same case without a pump, so the pair of runs shows the
 * pressure and downstream-concentration reduction.
 */
function buildPumpedInterspace(parameters: FestimProjectTemplateParameters): FestimState {
    const layer = numericParameter(parameters, 'layerMm', 1, 0.1, 10) / 1000;
    const gap = numericParameter(parameters, 'gapMm', 1, 0.1, 10) / 1000;
    const temperature = numericParameter(parameters, 'temperatureK', 600, 300, 1200);
    const pumpSpeed = numericParameter(parameters, 'pumpSpeed', 1e-3, 0, 1);
    const xInnerLeft = layer;
    const xInnerRight = layer + gap;
    const xOuterRight = xInnerRight + layer;
    const state = baseState('Pumped interspace — two 1D membranes');
    state.metadata.description =
        'Two disconnected 1D tungsten membranes across an H2 gas gap: surface reactions at both inner faces, a live enclosure pressure, and a vacuum pump.';
    state.mesh = [
        {
            id: 1,
            kind: 'mesh1d',
            name: 'Two membranes',
            coordinateSystem: 'cartesian',
            meshDimension: 1,
            blocks: [uniformVertices(0, xInnerLeft, 60), uniformVertices(xInnerRight, xOuterRight, 60)]
        }
    ];
    state.materials = [{ id: 1, name: 'Tungsten', d0: 1e-7, eD: 0.2 }];
    state.subdomains = [
        { id: 1, kind: 'volume', name: 'left membrane', borders: [0, xInnerLeft], materialId: 1 },
        { id: 2, kind: 'volume', name: 'right membrane', borders: [xInnerRight, xOuterRight], materialId: 1 },
        { id: 1, kind: 'surface', name: 'outer_left', x: 0 },
        { id: 2, kind: 'surface', name: 'inner_left', x: xInnerLeft },
        { id: 3, kind: 'surface', name: 'inner_right', x: xInnerRight },
        { id: 4, kind: 'surface', name: 'outer_right', x: xOuterRight }
    ];
    state.species = [{ id: 1, name: 'H', mobile: true, subdomains: [1, 2] }];
    state.problemKind = 'discontinuous';
    state.discontinuousProblem = [{ id: 1, name: 'Interspace' }];
    state.temperature = [{ id: 1, kind: 'constant', value: temperature }];
    state.enclosures = [
        {
            id: 1,
            name: 'Interspace gas',
            volume: 1e-7,
            species: [{ id: 1, name: 'H2', initialPressure: 0 }],
            temperature,
            surfaces: [
                { surfaceId: 2, area: 1e-2 },
                { surfaceId: 3, area: 1e-2 }
            ],
            openings: [{ kind: 'pump', pumpingSpeed: pumpSpeed }],
            gasConstant: 'k_B_SI'
        }
    ];
    state.initialConditions = [1, 2].map((volumeId) => ({
        id: volumeId,
        kind: 'concentration' as const,
        volumeId,
        speciesId: 1,
        value: 0
    }));
    state.boundaryConditions = [
        { id: 1, kind: 'fixed-concentration', subdomainId: 1, speciesId: 1, value: 1e21 },
        { id: 2, kind: 'fixed-concentration', subdomainId: 4, speciesId: 1, value: 0 },
        {
            id: 3,
            kind: 'surface-reaction',
            subdomainId: 2,
            reactantIds: [1, 1],
            gasPressure: { kind: 'gasSpecies', speciesId: 1 },
            kR0: 1e-26,
            eKr: 0,
            kD0: 1e14,
            eKd: 0
        },
        {
            id: 4,
            kind: 'surface-reaction',
            subdomainId: 3,
            reactantIds: [1, 1],
            gasPressure: { kind: 'gasSpecies', speciesId: 1 },
            kR0: 1e-26,
            eKr: 0,
            kD0: 1e14,
            eKd: 0
        }
    ];
    state.settings.transient = true;
    state.settings.finalTime = 2000;
    state.settings.atol = 1e10;
    state.settings.rtol = 1e-10;
    state.settings.stepsize = { initialValue: 20 };
    state.exports = [
        { id: 1, kind: 'GasPressure', name: 'H2', filename: 'gas_pressure.csv' },
        { id: 2, kind: 'Profile1D', speciesId: 1, subdomainId: 1, times: [2000] },
        { id: 3, kind: 'Profile1D', speciesId: 1, subdomainId: 2, times: [2000] },
        { id: 4, kind: 'TotalVolume', speciesId: 1, volumeId: 1, filename: 'left_membrane_inventory.csv' },
        { id: 5, kind: 'TotalVolume', speciesId: 1, volumeId: 2, filename: 'right_membrane_inventory.csv' }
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
 * Task 08 half-monoblock: three materials, two LTE interfaces, and a round
 * coolant channel on the bundled FESTIM-workshop mesh. Material data follows
 * the workshop case; the temperature is an analytic linear profile so the
 * starter does not need a separate heat solve.
 */
function buildMonoblock3d(parameters: FestimProjectTemplateParameters): FestimState {
    const penaltyExponent = numericParameter(parameters, 'penaltyExponent', 18, 10, 20);
    const state = baseState('3D monoblock — W/Cu/CuCrZr');
    state.metadata.description =
        'FESTIM workshop task 08 half-monoblock: W armour, 1 mm Cu interlayer, CuCrZr tube, and two LTE interfaces. Steady heat solve and material data follow the workshop case.';
    state.mesh = [
        {
            id: 1,
            kind: 'xdmf',
            name: 'Task 08 half monoblock',
            coordinateSystem: 'cartesian',
            meshDimension: 3,
            volumeFile: `${MONOBLOCK_3D_TEMPLATE_MESH_DIRECTORY}/volume.xdmf`,
            facetFile: `${MONOBLOCK_3D_TEMPLATE_MESH_DIRECTORY}/facet.xdmf`,
            meshName: 'Grid',
            volumeMeshtagsName: 'Grid',
            surfaceMeshtagsName: 'Grid'
        }
    ];
    state.materials = [
        {
            id: 1,
            name: 'Tungsten',
            d0: 4.1e-7,
            eD: 0.39,
            kS0: 1.87e24,
            eKS: 1.04,
            solubilityLaw: 'sievert',
            thermalConductivity: 100
        },
        {
            id: 2,
            name: 'Copper',
            d0: 6.6e-7,
            eD: 0.387,
            kS0: 3.14e24,
            eKS: 0.572,
            solubilityLaw: 'sievert',
            thermalConductivity: 350
        },
        {
            id: 3,
            name: 'CuCrZr',
            d0: 3.92e-7,
            eD: 0.418,
            kS0: 4.28e23,
            eKS: 0.387,
            solubilityLaw: 'sievert',
            thermalConductivity: 350
        }
    ];
    state.subdomains = [
        { id: 6, kind: 'volume', name: 'tungsten', materialId: 1 },
        { id: 7, kind: 'volume', name: 'copper', materialId: 2 },
        { id: 8, kind: 'volume', name: 'cucrzr', materialId: 3 },
        { id: 9, kind: 'surface', name: 'top_surface' },
        { id: 10, kind: 'surface', name: 'cooling_surface' },
        { id: 11, kind: 'surface', name: 'poloidal_tungsten' },
        { id: 12, kind: 'surface', name: 'poloidal_copper' },
        { id: 13, kind: 'surface', name: 'poloidal_cucrzr' },
        { id: 14, kind: 'surface', name: 'toroidal' },
        { id: 15, kind: 'surface', name: 'bottom' }
    ];
    state.regionLinks = [
        { selector: 'bottom', id: 15, kind: 'surface' },
        { selector: 'cooling_surface', id: 10, kind: 'surface' },
        { selector: 'copper', id: 7, kind: 'volume', materialId: 2 },
        { selector: 'cucrzr', id: 8, kind: 'volume', materialId: 3 },
        { selector: 'poloidal_copper', id: 12, kind: 'surface' },
        { selector: 'poloidal_cucrzr', id: 13, kind: 'surface' },
        { selector: 'poloidal_tungsten', id: 11, kind: 'surface' },
        { selector: 'top_surface', id: 9, kind: 'surface' },
        { selector: 'toroidal', id: 14, kind: 'surface' },
        { selector: 'tungsten', id: 6, kind: 'volume', materialId: 1 }
    ];
    state.species = [{ id: 1, name: 'H', mobile: true, subdomains: [6, 7, 8] }];
    state.initialConditions = [6, 7, 8].map((volumeId, index) => ({
        id: index + 1,
        kind: 'concentration' as const,
        volumeId,
        speciesId: 1,
        value: 0
    }));
    state.problemKind = 'discontinuous';
    state.discontinuousProblem = [{ id: 1, name: 'Task 08 interfaces' }];
    state.interfaces = [
        {
            id: 16,
            name: 'interface_tungsten_copper',
            subdomains: [6, 7],
            mode: 'lte',
            method: 'penalty',
            penaltyTerm: 10 ** penaltyExponent
        },
        {
            id: 17,
            name: 'interface_copper_cucrzr',
            subdomains: [7, 8],
            mode: 'lte',
            method: 'penalty',
            penaltyTerm: 10 ** penaltyExponent
        }
    ];
    state.settings.transient = false;
    state.settings.finalTime = 0;
    state.settings.atol = 1e-8;
    state.settings.rtol = 1e-10;
    state.settings.maxIterations = 10;
    state.settings.stepsize = { initialValue: 1 };
    state.heatProblem = [
        {
            id: 1,
            name: 'Task 08 steady heat solve',
            transient: false,
            handoff: true,
            settings: {
                ...state.settings,
                atol: 1e-8,
                rtol: 1e-10,
                maxIterations: 10,
                elementDegree: 1
            }
        }
    ];
    state.temperature = [{ id: 1, kind: 'heat-handoff', heatProblemId: 1 }];
    state.boundaryConditions = [
        {
            id: 1,
            kind: 'fixed-concentration',
            subdomainId: 9,
            speciesId: 1,
            value: {
                kind: 'callable',
                args: ['T'],
                expr: '1.61e22 * 9.52e-10 / (4.1e-7 * ufl.exp(-0.39 / F.k_B / T))'
            }
        }
    ];
    for (const subdomainId of [10, 11, 12, 13, 14, 15]) {
        state.boundaryConditions.push({
            id: state.boundaryConditions.length + 1,
            kind: 'fixed-concentration',
            subdomainId,
            speciesId: 1,
            value: 0
        });
    }
    state.boundaryConditions.push(
        { id: 8, kind: 'heat-flux', subdomainId: 9, value: 10e6 },
        {
            id: 9,
            kind: 'heat-flux',
            subdomainId: 10,
            value: { kind: 'callable', args: ['T'], expr: '7e4 * (323 - T)' }
        }
    );
    state.exports = [
        { id: 1, kind: 'SpeciesExport', speciesId: 1, subdomainId: 6, filename: 'hydrogen_tungsten.vtkhdf', format: 'vtkhdf' },
        { id: 2, kind: 'SpeciesExport', speciesId: 1, subdomainId: 7, filename: 'hydrogen_copper.vtkhdf', format: 'vtkhdf' },
        { id: 3, kind: 'SpeciesExport', speciesId: 1, subdomainId: 8, filename: 'hydrogen_cucrzr.vtkhdf', format: 'vtkhdf' },
        { id: 4, kind: 'TotalVolume', speciesId: 1, volumeId: 6, filename: 'inventory_tungsten.csv' },
        { id: 5, kind: 'TotalVolume', speciesId: 1, volumeId: 7, filename: 'inventory_copper.csv' },
        { id: 6, kind: 'TotalVolume', speciesId: 1, volumeId: 8, filename: 'inventory_cucrzr.csv' },
        { id: 7, kind: 'SurfaceFlux', speciesId: 1, surfaceId: 10, filename: 'coolant_flux.csv' },
        { id: 8, kind: 'SurfaceFlux', speciesId: 1, surfaceId: 11, filename: 'poloidal_w_flux.csv' },
        { id: 9, kind: 'SurfaceFlux', speciesId: 1, surfaceId: 12, filename: 'poloidal_cu_flux.csv' },
        { id: 10, kind: 'SurfaceFlux', speciesId: 1, surfaceId: 13, filename: 'poloidal_cucrzr_flux.csv' },
        { id: 11, kind: 'SurfaceFlux', speciesId: 1, surfaceId: 14, filename: 'toroidal_flux.csv' },
        { id: 12, kind: 'SurfaceFlux', speciesId: 1, surfaceId: 15, filename: 'bottom_flux.csv' },
        { id: 13, kind: 'TemperatureExport', filename: 'task08_temperature.vtkhdf', format: 'vtkhdf' }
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
        name: '1D TDS — tungsten with two traps',
        description: '20 µm tungsten wall with two Arrhenius traps, Gaussian hydrogen implantation, and an 8 K/s thermal-desorption ramp.',
        icon: 'codicon codicon-graph-line',
        whatYouGet: [
            'Graded 1D mesh resolving the 30 nm implantation layer',
            'Mobile H plus two mobile–immobile trap pairs with implicit empty sites',
            'Gaussian implantation, a 400 s implant, and a conditional 8 K/s ramp',
            'Three inventory CSVs, left/right desorption fluxes, and milestone profiles'
        ],
        parameters: [
            { key: 'thicknessUm', label: 'Wall thickness', unit: 'µm', default: 20, min: 5, max: 100, step: 1 },
            { key: 'implantTemperatureK', label: 'Implant temperature', unit: 'K', default: 300, min: 300, max: 800, step: 10 },
            { key: 'rampRateKPerS', label: 'TDS ramp rate', unit: 'K/s', default: 8, min: 0.1, max: 50, step: 0.1 },
            { key: 'implantTimeS', label: 'Implant time', unit: 's', default: 400, min: 10, max: 2000, step: 10 }
        ],
        requires: 'Needs a Python environment with FESTIM and DOLFINx to run.'
    },
    {
        id: 'permeation-barrier',
        name: 'Permeation barrier',
        description: '1D barrier/tungsten/barrier stack with two LTE interfaces and a permeation-reduction comparison.',
        icon: 'codicon codicon-shield',
        whatYouGet: [
            'Three-block 1D mesh with two interfaces',
            'Per-volume fields and profiles',
            'Downstream flux for the permeation-reduction comparison'
        ],
        parameters: [
            { key: 'barrierThicknessUm', label: 'Barrier thickness', unit: 'µm', default: 1, min: 0.1, max: 10, step: 0.1 },
            { key: 'substrateThicknessMm', label: 'Substrate thickness', unit: 'mm', default: 3, min: 0.1, max: 10, step: 0.1 },
            { key: 'temperatureK', label: 'Temperature', unit: 'K', default: 600, min: 300, max: 1200, step: 10 },
            { key: 'pressurePa', label: 'Upstream pressure', unit: 'Pa', default: 100, min: 1, max: 1e6, step: 1 },
            { key: 'penaltyExponent', label: 'LTE penalty exponent', default: 10, min: 6, max: 20, step: 1 }
        ],
        requires: 'Needs a Python environment with FESTIM, DOLFINx, and h5py to run.'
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
        id: 'arc-blanket-sector',
        name: 'ARC blanket sector (3D)',
        description:
            'ARC V3A 10° FLiBe blanket sector with a transient tritium source; zero concentration on the plasma-facing and outer surfaces, wedge cuts no-flux.',
        icon: 'codicon codicon-globe',
        badge: '3D',
        whatYouGet: [
            'Bundled 10° ARC V3A FLiBe blanket mesh',
            'Transient tritium generation source',
            'VTKHDF time series, inventory, and plasma-facing/outer surface fluxes'
        ],
        parameters: [
            { key: 'temperatureK', label: 'Temperature', unit: 'K', default: 900, min: 300, max: 1500, step: 10 },
            { key: 'finalTimeS', label: 'Final time', unit: 's', default: 1800, min: 60, max: 7200, step: 60 },
            { key: 'sourceScale', label: 'Tritium source', unit: 'm^-3 s^-1', default: 1e18, min: 1e15, max: 1e22, step: 1e15 }
        ],
        requires: 'Needs a Python environment with FESTIM, DOLFINx, and h5py to run.'
    },
    {
        id: 'simple-permeation',
        name: 'Simple permeation',
        description: '1D slab with a Sieverts upstream, zero downstream, and a 100 s permeation transient.',
        icon: 'codicon codicon-arrow-right',
        whatYouGet: [
            '1D Cartesian slab with two tagged surfaces',
            'Sieverts upstream and zero-concentration downstream',
            'Downstream permeation-flux CSV for the analytical comparison'
        ],
        parameters: [
            { key: 'thicknessUm', label: 'Slab thickness', unit: 'µm', default: 300, min: 10, max: 1000, step: 10 },
            { key: 'temperatureK', label: 'Temperature', unit: 'K', default: 500, min: 300, max: 1200, step: 10 },
            { key: 'pressurePa', label: 'Upstream pressure', unit: 'Pa', default: 100, min: 1, max: 1e6, step: 1 }
        ],
        requires: 'Needs a Python environment with FESTIM and DOLFINx to run.'
    },
    {
        id: 'heat-transfer',
        name: 'Heat transfer',
        description: '2D steady conduction with a volumetric source and mixed thermal boundaries.',
        icon: 'codicon codicon-thermometer',
        whatYouGet: ['Bundled 2D unit-square mesh', 'Volumetric heat source and mixed BCs', 'Temperature field in the native viewer'],
        parameters: [
            { key: 'sourceScale', label: 'Source scale', default: 1, min: 0.1, max: 10, step: 0.1 },
            { key: 'coldSideK', label: 'Left-side base temperature', unit: 'K', default: 350, min: 250, max: 800, step: 10 },
            { key: 'hScale', label: 'Convection scale', default: 100, min: 1, max: 1000, step: 10 }
        ],
        requires: 'Needs a Python environment with FESTIM, DOLFINx, and h5py to run.'
    },
    {
        id: 'pumped-interspace',
        name: 'Pumped interspace',
        description: 'Two 1D membranes, an H2 gap, surface reactions, and a vacuum pump.',
        icon: 'codicon codicon-beaker',
        whatYouGet: ['Disconnected 1D blocks', 'Live H2 enclosure pressure', 'Pump vs no-pump reduction'],
        parameters: [
            { key: 'pumpSpeed', label: 'Pumping speed', unit: 'm³/s', default: 1e-3, min: 0, max: 1, step: 1e-4 },
            { key: 'gapMm', label: 'Gap thickness', unit: 'mm', default: 1, min: 0.1, max: 10, step: 0.1 },
            { key: 'layerMm', label: 'Membrane thickness', unit: 'mm', default: 1, min: 0.1, max: 10, step: 0.1 },
            { key: 'temperatureK', label: 'Temperature', unit: 'K', default: 600, min: 300, max: 1200, step: 10 }
        ],
        requires: 'Needs a Python environment with FESTIM and DOLFINx ≥ 0.11 to run.'
    },
    {
        id: 'advection-diffusion',
        name: 'Advection-diffusion',
        description: '2D unit-square transport with a parabolic channel velocity and an outflow boundary.',
        icon: 'codicon codicon-wind',
        whatYouGet: ['Bundled 2D mesh', 'Parabolic velocity + OutflowBC', 'Concentration field in the viewer'],
        parameters: [
            { key: 'velocityMmPerS', label: 'Centerline velocity', unit: 'mm/s', default: 1, min: 0, max: 100, step: 0.1 },
            { key: 'temperatureK', label: 'Temperature', unit: 'K', default: 500, min: 300, max: 1200, step: 10 }
        ],
        requires: 'Needs a Python environment with FESTIM, DOLFINx, and h5py to run.'
    },
    {
        id: 'microstructure-2d',
        name: 'Microstructure 2D',
        description: 'Deterministic 2D grain/grain-boundary mesh with two materials and a steady permeation field.',
        icon: 'codicon codicon-symbol-structure',
        badge: 'Advanced',
        whatYouGet: ['Bundled 6-grain Voronoi mesh', 'Grain and grain-boundary materials', 'Steady H field in the viewer'],
        parameters: [],
        requires: 'Needs a Python environment with FESTIM, DOLFINx, and h5py to run.'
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
        id: 'monoblock-3d',
        name: '3D monoblock',
        description:
            'W/Cu/CuCrZr monoblock with a round coolant channel, the task 08 steady heat solve, and concentration discontinuities at both interfaces.',
        icon: 'codicon codicon-circle-large-outline',
        badge: 'Workshop case',
        whatYouGet: [
            'Bundled FESTIM workshop task 08 half-monoblock mesh (95,616 tetrahedra)',
            'Three materials and two LTE interfaces',
            'Per-volume fields, temperature, inventories, and the task 08 surface fluxes'
        ],
        parameters: [{ key: 'penaltyExponent', label: 'Penalty exponent', default: 18, min: 10, max: 20, step: 1 }],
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
        case 'permeation-barrier':
            return buildPermeationBarrier(parameters);
        case 'arc-blanket':
            return buildArcBlanket(parameters);
        case 'arc-blanket-sector':
            return buildArcBlanketSector(parameters);
        case 'simple-permeation':
            return buildSimplePermeation(parameters);
        case 'heat-transfer':
            return buildHeatTransfer(parameters);
        case 'pumped-interspace':
            return buildPumpedInterspace(parameters);
        case 'advection-diffusion':
            return buildAdvectionDiffusion(parameters);
        case 'microstructure-2d':
            return buildMicrostructure2d();
        case 'cad-component-3d':
            return buildCadComponent3d();
        case 'monoblock-3d':
            return buildMonoblock3d(parameters);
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
            const thickness = numericParameter(parameters, 'thicknessUm', 20, 5, 100);
            const legacyTemperature = numericParameter(parameters, 'temperatureK', 300, 300, 800);
            const implantTemperature = numericParameter(parameters, 'implantTemperatureK', legacyTemperature, 300, 800);
            const rampRate = numericParameter(parameters, 'rampRateKPerS', 8, 0.1, 50);
            return `Tungsten · ${formatPreviewValue(thickness)} µm · ${formatPreviewValue(implantTemperature)} K implant · ${formatPreviewValue(rampRate)} K/s ramp · two traps`;
        }
        case 'permeation-barrier': {
            const barrier = numericParameter(parameters, 'barrierThicknessUm', 1, 0.1, 10);
            const substrate = numericParameter(parameters, 'substrateThicknessMm', 3, 0.1, 10);
            const temperature = numericParameter(parameters, 'temperatureK', 600, 300, 1200);
            const pressure = numericParameter(parameters, 'pressurePa', 100, 1, 1e6);
            return `Barrier ${formatPreviewValue(barrier)} µm / W ${formatPreviewValue(substrate)} mm / barrier · ${formatPreviewValue(temperature)} K · ${formatPreviewValue(pressure)} Pa · two LTE interfaces`;
        }
        case 'arc-blanket': {
            const inner = numericParameter(parameters, 'innerRadiusMm', 10, 5, 50);
            const outer = numericParameter(parameters, 'outerRadiusMm', 20, 10, 100);
            return `PbLi cylinder · ${formatPreviewValue(inner)}–${formatPreviewValue(outer)} mm · cylindrical blanket`;
        }
        case 'arc-blanket-sector': {
            const finalTime = numericParameter(parameters, 'finalTimeS', 1800, 60, 7200);
            const source = numericParameter(parameters, 'sourceScale', 1e18, 1e15, 1e22);
            return `ARC V3A 10° FLiBe blanket · ${formatPreviewValue(finalTime)} s transient · source ${formatPreviewValue(source)} m^-3 s^-1`;
        }
        case 'simple-permeation': {
            const thickness = numericParameter(parameters, 'thicknessUm', 300, 10, 1000);
            const temperature = numericParameter(parameters, 'temperatureK', 500, 300, 1200);
            const pressure = numericParameter(parameters, 'pressurePa', 100, 1, 1e6);
            return `Simple permeation · ${formatPreviewValue(thickness)} µm · ${formatPreviewValue(temperature)} K · ${formatPreviewValue(pressure)} Pa upstream`;
        }
        case 'heat-transfer': {
            const sourceScale = numericParameter(parameters, 'sourceScale', 1, 0.1, 10);
            const coldSideK = numericParameter(parameters, 'coldSideK', 350, 250, 800);
            const hScale = numericParameter(parameters, 'hScale', 100, 1, 1000);
            return `2D unit square · source ×${formatPreviewValue(sourceScale)} · left ${formatPreviewValue(coldSideK)} K · convection ×${formatPreviewValue(hScale)}`;
        }
        case 'pumped-interspace': {
            const layer = numericParameter(parameters, 'layerMm', 1, 0.1, 10);
            const gap = numericParameter(parameters, 'gapMm', 1, 0.1, 10);
            const temperature = numericParameter(parameters, 'temperatureK', 600, 300, 1200);
            const pumpSpeed = numericParameter(parameters, 'pumpSpeed', 1e-3, 0, 1);
            return `Two W membranes · ${formatPreviewValue(layer)} mm each · ${formatPreviewValue(gap)} mm H2 gap · ${formatPreviewValue(temperature)} K · pump ${formatPreviewValue(pumpSpeed)} m³/s`;
        }
        case 'advection-diffusion': {
            const velocityMmPerS = numericParameter(parameters, 'velocityMmPerS', 1, 0, 100);
            const temperature = numericParameter(parameters, 'temperatureK', 500, 300, 1200);
            return `2D unit square · ${formatPreviewValue(velocityMmPerS)} mm/s centerline · ${formatPreviewValue(temperature)} K · outflow right`;
        }
        case 'cad-component-3d':
            return 'W 0.5 mm over EUROFER97 1.5 mm · bundled 3D tetrahedral mesh';
        case 'microstructure-2d':
            return '6-grain Voronoi · grain/grain-boundary tags · steady H 0 → 1';
        case 'monoblock-3d':
            return 'Task 08 half monoblock · W/Cu/CuCrZr · steady heat solve · two LTE interfaces';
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
