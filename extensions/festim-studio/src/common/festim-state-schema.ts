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
 * FESTIM State Schema
 *
 * Defines the JSON schema for the complete FESTIM simulation state stored in
 * `.nuke-festim` project files. This is the central data model for the
 * no-code simulation builder: the schema is the durable artifact, and the
 * generated `model.py` is derived from it (FESTIM exposes a Python API only
 * and ships no declarative file format to round-trip).
 *
 * All sections are additive and optional-by-default: the default state has
 * empty collections plus solver settings defaults, and later sections only
 * add their own entries. Schema evolution goes through
 * `festim-state-migration.ts`; bump {@link FESTIM_STATE_SCHEMA_VERSION} only
 * with a no-op migration so older files chain forward.
 *
 * @module festim-studio/common
 */

import type { FestimDisplayUnits } from './units';
import { FESTIM_DISPLAY_UNIT_CHOICES } from './units';
import { isHeatOnlyProject } from './state-classification';
import type { CfdPatch } from './festim-protocol';

export type { FestimDisplayUnits } from './units';

// ============================================================================
// Core Metadata
// ============================================================================

/** Project metadata for a FESTIM simulation. */
export interface FestimProjectMetadata {
    /** Schema version for migration/compatibility. */
    version: string;
    /** Project name. */
    name: string;
    /** Optional project description. */
    description?: string;
    /** Author information. */
    author?: string;
    /** Creation timestamp (ISO 8601). */
    created: string;
    /** Last modification timestamp (ISO 8601). */
    modified: string;
}

// ============================================================================
// Mesh
// ============================================================================

/** Coordinate-system rules enforced by the mesh (SI units throughout). */
export type FestimCoordinateSystem = 'cartesian' | 'cylindrical' | 'spherical';

/** Checkpoint backends accepted by `read_function_from_file` (`adios2` writes `.bp`, `h5py` writes `.h5`). */
export type FestimCheckpointBackend = 'adios2' | 'h5py';

/** Visualisation field formats whose values live on mesh nodes and cannot be read back as checkpoints. */
export const FESTIM_VIZ_FORMATS: ReadonlySet<string> = new Set(['vtx', 'vtkhdf', 'xdmf']);

/** Accepted DOLFINx log levels for solver verbosity. */
export const FESTIM_LOG_LEVELS: ReadonlySet<string> = new Set(['INFO', 'DEBUG']);

/**
 * Troubleshooting playbook surfaced in the UI when a run fails. Keys are
 * failure symptoms, values are the first moves to try.
 */
export const FESTIM_TROUBLESHOOTING: Readonly<Record<string, string>> = Object.freeze({
    'SNES diverge':
        'Reduce the timestep and refine the mesh near steep gradients; if the solver converges above tolerance, increase the tolerance. Rerun with log level DEBUG to inspect the SNES iterations.',
    'zero solution':
        'The solver converged without solving (atol too high for the concentration magnitude; concentrations are commonly 1e10–1e20 atoms/m^3). Loosen atol toward 1e10 with rtol 1e-10 and rerun with log level INFO.',
    'missing API':
        'The selected FESTIM build does not export a class this case uses (for example F.InterfaceReaction). Upgrade to festim 2.2 or newer.'
});

/**
 * Integral measure weight for a coordinate system, assuming full angular
 * coverage. Cylindrical quantities are per unit axial length.
 */
export function integrationWeightNote(system: FestimCoordinateSystem): string {
    if (system === 'cylindrical') {
        return 'Cylindrical integration weight is 2πr (1/(2πr) per unit mesh measure).';
    }
    if (system === 'spherical') {
        return 'Spherical integration weight is 4πr² (1/(4πr²) per unit mesh measure).';
    }
    return 'Cartesian integration weight is 1.';
}

/** Deterministic FESTIM ids for region selectors: ids follow sorted selector order, so a remesh never rebinds physics. */
export function assignRegionLinkIds(selectors: string[]): FestimRegionLink[] {
    const sorted = [...selectors].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return sorted.map((selector, index) => ({ selector, id: index + 1, kind: 'volume' as const }));
}

/**
 * Graded-refinement preset for a 1D mesh. Vertices already materialize the
 * preset; generated `model.py` emits the vertices only.
 */
export interface FestimMeshGradedRefinement {
    /** Refinement distribution (`uniform` or `linear`). */
    type: 'uniform' | 'linear';
}

/**
 * Mesh definition for one case. The empty default carries no mesh; the
 * single-entry case holds the one mesh the problem is solved on, and a
 * multi-entry mesh list holds disconnected 1D blocks.
 */
export interface FestimMesh {
    /** Unique mesh id (non-zero, unique within the project). */
    id: number;
    /** Mesh source: 1D authoring, XDMF ingestion, an external DOLFINx mesh object, or a refused external kind. */
    kind: 'mesh1d' | 'xdmf' | 'dolfinx' | 'external';
    /** Human-readable name. */
    name?: string;
    /** Coordinate system (`cartesian`, `cylindrical`, or `spherical`). */
    coordinateSystem?: FestimCoordinateSystem;
    /** Topological mesh dimension (1, 2, or 3); spherical requires 1, cylindrical requires 1 or 2. */
    meshDimension?: number;
    /** Graded-refinement preset (1D meshes only). */
    gradedRefinement?: FestimMeshGradedRefinement;
    /** 1D vertices (one block, metres). */
    vertices?: number[];
    /** 1D disconnected blocks (each block a sorted vertex list, metres). */
    blocks?: number[][];
    /** XDMF volume file (project-relative, `xdmf` meshes only). */
    volumeFile?: string;
    /** XDMF facet file (project-relative, `xdmf` meshes only). */
    facetFile?: string;
    /** XDMF mesh name in the volume file (`Grid` for meshio writers, `mesh` for direct DOLFINx writers). */
    meshName?: string;
    /** XDMF volume meshtags name (`Grid` for meshio writers, `mesh_tags` for direct DOLFINx writers). */
    volumeMeshtagsName?: string;
    /** XDMF surface meshtags name (`Grid` for meshio writers, `mesh_tags` for direct DOLFINx writers). */
    surfaceMeshtagsName?: string;
    /** DOLFINx mesh variable name for `F.Mesh(mesh=...)` (`dolfinx` meshes only; built outside the schema). */
    dolfinxMesh?: string;
}

/**
 * Coordinate predicate for hand-built DOLFINx meshes. `x-le`/`x-ge` select
 * `x[axis] <= value` / `>= value`, `x-eq`/`isclose` select `isclose(x[axis], value)`,
 * `x-between` selects `min <= x[axis] <= max`, and `custom` carries a raw
 * `lambda x:` body. A single subdomain per namespace without a locator claims
 * every cell / exterior facet; with several, a locator is mandatory.
 */
export interface FestimLocator {
    /** Predicate kind. */
    kind: 'x-le' | 'x-ge' | 'x-eq' | 'x-between' | 'isclose' | 'custom';
    /** Coordinate axis index (`x[0]` by default; `x[0]` is the radius in cylindrical/spherical systems). */
    axis?: number;
    /** Threshold for inequality and equality predicates (metres). */
    value?: number;
    /** Lower bound for `x-between` (metres). */
    min?: number;
    /** Upper bound for `x-between` (metres). */
    max?: number;
    /** Raw predicate body for `custom` (`lambda x:` body without the prefix). */
    expr?: string;
}

/**
 * Persisted CAD selector to FESTIM subdomain link. Ids are assigned in sorted
 * selector order (see {@link assignRegionLinkIds}) so a remesh never silently
 * rebinds physics; the region manifest stays the CAD-side contract.
 */
export interface FestimRegionLink {
    /** CAD selector or region-manifest name. */
    selector: string;
    /** FESTIM subdomain id this selector maps to. */
    id: number;
    /** Subdomain namespace for the id. */
    kind?: 'volume' | 'surface';
    /** Linked material id for traceability (physics numbers live in the FESTIM schema, not the CAD cards). */
    materialId?: number;
    /** CAD surface role copied from the mesh handoff (surface links only; advisory, never physics). */
    role?: string;
}

/**
 * Checkpoint import descriptor for `read_function_from_file(filename, name,
 * timestamp, mesh, backend)`. `backend` selects the storage backend
 * (`adios2` for `.bp`, `h5py` for `.h5`); visualisation formats carry values
 * interpolated onto mesh nodes, not a dofmap, and cannot be read back.
 * `meshId` points at the target mesh when restarting on a different mesh.
 */
export interface FestimCheckpointImport {
    /** Checkpoint file (project-relative `.bp` or `.h5`). */
    filename: string;
    /** Stored function name (`f` for the heat solution). */
    name?: string;
    /** Stored timestamp. */
    timestamp?: number;
    /** Storage backend. */
    backend?: FestimCheckpointBackend;
    /** Function-space family (`P` by default; must match the written space). */
    family?: string;
    /** Function-space order (must match the written space). */
    order?: number;
    /** Rebuild the function on this mesh id, interpolating from the checkpoint mesh. */
    meshId?: number;
}

/** Infer the io4dolfinx backend from a checkpoint filename extension (`.bp` → `adios2`, `.h5` → `h5py`). */
export function inferCheckpointBackend(filename: string | undefined): FestimCheckpointBackend | undefined {
    if (typeof filename !== 'string') {
        return undefined;
    }
    const lower = filename.trim().toLowerCase();
    if (lower.endsWith('.bp')) {
        return 'adios2';
    }
    if (lower.endsWith('.h5')) {
        return 'h5py';
    }
    return undefined;
}

/** Checkpoint-export backend: the filename extension wins, otherwise the FESTIM default (`adios2`). */
export function checkpointExportBackend(filename: string | undefined): FestimCheckpointBackend {
    return inferCheckpointBackend(filename) ?? 'adios2';
}

// ============================================================================
// Subdomains
// ============================================================================

/**
 * Volume or surface subdomain. Ids are the tagging identifiers for the
 * mesh tags: every `id != 0` and ids are unique per namespace (volumes and
 * surfaces separately, except codim-1 manifolds and interfaces, which share
 * the facet namespace).
 */
export interface FestimSubdomain {
    /** Unique subdomain id (non-zero, unique per namespace). */
    id: number;
    /** Volume (codim-0 / manifold) or surface (boundary) subdomain. */
    kind: 'volume' | 'surface';
    /** Human-readable name. */
    name?: string;
    /** Material name this volume carries (volume subdomains only). */
    material?: string;
    /** Material id this volume carries (volume subdomains only; takes precedence over `material`). */
    materialId?: number;
    /** Codimension: `undefined` means bulk/boundary, otherwise `dim - 1` / `dim - 2` manifold. */
    dim?: number;
    /** 1D volume borders `[x0, x1]` in metres (volume subdomains only). */
    borders?: [number, number];
    /** 1D surface position in metres (surface subdomains only). */
    x?: number;
    /** Coordinate predicate for hand-built DOLFINx meshes (see {@link FestimLocator}). */
    locator?: FestimLocator;
}

// ============================================================================
// Materials
// ============================================================================

/**
 * Material definition. Carries the transport numbers FESTIM requires
 * (Arrhenius diffusion/solubility pairs, solubility law, thermal fields);
 * links to CAD material cards are traceability only, never physics numbers.
 */
export interface FestimMaterial {
    /** Unique material id. */
    id: number;
    /** Material name (unique within the project). */
    name: string;
    /** Diffusion pre-exponential `D_0` (m^2/s, single species or per-species map). */
    d0?: number | Record<string, number>;
    /** Diffusion activation energy `E_D` (eV, single species or per-species map). */
    eD?: number | Record<string, number>;
    /** Solubility pre-exponential `K_S_0` (m^-3 Pa^-0.5, single species or per-species map). */
    kS0?: number | Record<string, number>;
    /** Solubility activation energy `E_K_S` (eV, single species or per-species map). */
    eKS?: number | Record<string, number>;
    /** Solubility law. */
    solubilityLaw?: 'sievert' | 'henry' | 'none';
    /** Curated fusion-library entry id this material was started from (traceability marker, not physics values). */
    library?: string;
    /** Law/units citation for the library entry (display only; values stay user-owned). */
    citation?: string;
    /** Thermal conductivity `lambda` (W/m/K, constant or callable of `T`). */
    thermalConductivity?: number | FestimCallableValue;
    /** Density `rho` (kg/m^3, constant or callable of `T`). */
    density?: number | FestimCallableValue;
    /** Heat capacity `C_p` (J/kg/K, constant or callable of `T`). */
    heatCapacity?: number | FestimCallableValue;
    /** CFD-derived diffusivity checkpoint (set by the same-mesh CFD import; takes precedence over `d0`/`eD` at codegen). */
    diffusivity?: FestimDiffusivityOverride;
    /**
     * Direct diffusion override (`D: fem.Function`) is not representable in the
     * schema and is rejected with guidance; `d0`/`eD` carry diffusion instead.
     */
}

/**
 * CFD-derived diffusivity override for a material. The override replaces the
 * Arrhenius pair at codegen time (`F.Material(D=read_function_from_file(...))`)
 * while `d0`/`eD` stay in state for the import calculation and provenance.
 * The referenced checkpoint is written by the same-mesh CFD field import.
 */
export interface FestimDiffusivityOverride {
    /** Override kind: always a checkpoint field. */
    kind: 'checkpoint';
    /** Checkpoint `read_function_from_file` descriptor (`name` `D_eff`, `timestamp` 0, `h5py`). */
    checkpoint: FestimCheckpointImport;
    /** Provenance marker: the field comes from a CFD import. */
    source: 'cfd';
    /** Id of the `cfd` entry that wrote the checkpoint. */
    cfdImportId: number;
    /** Material id the override belongs to (must equal the host material). */
    materialId: number;
    /** Mobile species id the override applies to. */
    speciesId: number;
}

// ============================================================================
// Species and Reactions
// ============================================================================

/** Species definition (mobile diffuses, immobile evolves only via reactions/sources). */
export interface FestimSpecies {
    /** Unique species id. */
    id: number;
    /** Species name (unique within the project). */
    name: string;
    /** Whether this species diffuses with the material diffusion coefficient. */
    mobile: boolean;
    /** Restricting volume subdomain ids (required in the discontinuous family; must be non-empty, unique, and defined). */
    subdomains?: number[];
}

/** Reaction definition (Arrhenius, generic, base, or decay class). */
export interface FestimReaction {
    /** Unique reaction id. */
    id: number;
    /** Reaction class. */
    kind: 'arrhenius' | 'generic' | 'base' | 'decay';
    /** Human-readable name (emitted as the reaction comment in generated Python). */
    name?: string;
    /** Reactant species ids (duplicates encode stoichiometry). */
    reactants?: number[];
    /** Reactant species ids (alias of `reactants`). */
    reactantIds?: number[];
    /** Product species ids (duplicates encode stoichiometry). */
    products?: number[];
    /** Product species ids (alias of `products`). */
    productIds?: number[];
    /** Primary reactant species id (alias of the first `reactants` entry). */
    reactantId?: number;
    /** Primary product species id (alias of the first `products` entry). */
    productId?: number;
    /** Target volume subdomain id (omitted expands one reaction per volume). */
    volumeId?: number;
    /** Forward pre-exponential `k_0` (Arrhenius reactions). */
    k0?: number;
    /** Forward activation energy `E_k` (eV, Arrhenius reactions). */
    eK?: number;
    /** Backward pre-exponential `p_0` (Arrhenius reactions with a product). */
    p0?: number;
    /** Backward activation energy `E_p` (eV, Arrhenius reactions with a product). */
    eP?: number;
    /** Forward rate (generic reactions: constant, expression string, or callable over `x`/`t`/`T`). */
    forwardRate?: number | string | FestimCallableValue;
    /** Backward rate (generic reactions: constant, expression string, or callable over `x`/`t`/`T`). */
    backwardRate?: number | string | FestimCallableValue;
    /** Net reaction rate `R` (base reactions: constant, expression string, or callable over `x`/`t`/`T`). */
    reactionRate?: number | string | FestimCallableValue;
    /** Half-life (s, decay reactions; must be positive). */
    halfLife?: number;
    /** Callable-argument to species mapping (`arg_to_species`, keys are argument names). */
    argToSpecies?: Record<string, number>;
}

/**
 * Implicit species (trap sites with `c = n - sum(others)`). The implicit
 * species has no governing equation and is not listed in `model.species`; it
 * appears only as a reaction reactant. On codim-1 manifolds `n` must be a
 * float or a `callable(x, t)`; this schema is bulk-only, so `n` may also carry
 * temperature dependence through a bulk `callable` descriptor.
 */
export interface FestimImplicitSpecies {
    /** Unique implicit-species id. */
    id: number;
    /** Human-readable name. */
    name?: string;
    /** Trap-site density `n` (atoms/m^3, constant or callable). */
    n?: number | FestimCallableValue;
    /** Other species ids summed against `n`. */
    others?: number[];
    /** Restricting volume subdomain ids (required in the discontinuous family; must be non-empty, unique, and defined). */
    subdomains?: number[];
}

/** Trap definition (McNabb-Foster convenience: one per volume for multi-material). */
export interface FestimTrap {
    /** Unique trap id. */
    id: number;
    /** Human-readable name. */
    name?: string;
    /** Mobile species id this trap binds. */
    mobileSpeciesId?: number;
    /** Capture pre-exponential `k_0`. */
    k0?: number;
    /** Capture activation energy `E_k` (eV). */
    eK?: number;
    /** Detrapping pre-exponential `p_0`. */
    p0?: number;
    /** Detrapping activation energy `E_p` (eV). */
    eP?: number;
    /** Trap density `n` (atoms/m^3). */
    n?: number;
    /** Target volume subdomain id (omitted expands one trap per volume). */
    volumeId?: number;
}

// ============================================================================
// Sources and Initial Conditions
// ============================================================================

/** Gaussian implantation descriptor (`phi/(sigma*sqrt(2*pi)) * exp(-((x-Rp)/sigma)^2/2)`). */
export interface FestimImplantationDescriptor {
    /** Implantation flux `phi` (particles/m^2/s). */
    phi: number;
    /** Projected range `R_p` (m). */
    rP: number;
    /** Straggling `sigma` (m, positive). */
    sigma: number;
}

/** Particle or heat source definition. */
export interface FestimSource {
    /** Unique source id. */
    id: number;
    /** Particle source (m^-3 s^-1) or heat source (W/m^3). */
    kind: 'particle' | 'heat';
    /** Human-readable name. */
    name?: string;
    /** Target volume subdomain id. */
    volumeId?: number;
    /** Source strength (constant or callable over `x`/`t`/`T`; heat sources must not depend on `T`). */
    value?: number | FestimCallableValue | FestimTCallableValue;
    /** Target species id (particle sources only). */
    speciesId?: number;
    /** Species-dependent values keyed by callable argument name. */
    speciesDependentValue?: Record<string, number | FestimCallableValue>;
    /** Gaussian implantation descriptor (particle sources only; takes precedence over `value`). */
    implantation?: FestimImplantationDescriptor;
    /**
     * Checkpoint value import (`read_function_from_file`; takes precedence over
     * `value` and `implantation`). FESTIM accepts a `fem.Function` source value;
     * boundary-condition classes do not, so this option is sources-only.
     */
    checkpoint?: FestimCheckpointImport;
}

/** Initial condition definition. */
export interface FestimInitialCondition {
    /** Unique initial-condition id. */
    id: number;
    /** Concentration (atoms/m^3) or temperature (K). */
    kind: 'concentration' | 'temperature';
    /** Human-readable name. */
    name?: string;
    /** Target volume subdomain id. */
    volumeId?: number;
    /**
     * Initial value (constant or callable). Concentration accepts any callable;
     * temperature accepts `x`-only callables (spatial `ufl` expressions).
     */
    value?: number | FestimCallableValue | FestimTCallableValue;
    /** Target species id (concentration initial conditions only). */
    speciesId?: number;
    /** Species-dependent values keyed by callable argument name. */
    speciesDependentValue?: Record<string, number | FestimCallableValue>;
    /** Checkpoint import (`read_function_from_file`; takes precedence over `value`). */
    checkpoint?: FestimCheckpointImport;
}

// ============================================================================
// Boundary Conditions
// ============================================================================

/**
 * Time-only callable value descriptor (`lambda t: <expr>`). The expression
 * may use Python conditionals and must not reference the spatial coordinate
 * `x` or the temperature `T`.
 */
export interface FestimTCallableValue {
    /** Value-descriptor kind: always `tCallable` for time-only callables. */
    kind: 'tCallable';
    /** Python expression body (without the `lambda t:` prefix). */
    expr: string;
}

/**
 * Generic callable value descriptor (`lambda <args>: <expr>`). Spatial
 * expressions must use `ufl` operators; time-only expressions may use Python
 * conditionals. `args` lists which of `x`/`t`/`T` the callable uses.
 */
export interface FestimCallableValue {
    /** Value-descriptor kind: `callable` (generic), `spatial` (`x`-bearing), or `conditional` (`ufl.conditional` step). */
    kind: 'callable' | 'spatial' | 'conditional';
    /** Python expression body (without the `lambda ...:` prefix). */
    expr: string;
    /** Callable arguments (any subset of `x`, `t`, `T`). */
    args?: Array<'x' | 't' | 'T'>;
}

/**
 * Gas-species (live enclosure) pressure reference. The referenced gas species
 * lives in an enclosure and its partial pressure is an unknown of the problem.
 */
export interface FestimGasSpeciesPressure {
    /** Value-descriptor kind: always `gasSpecies` for live enclosure pressure. */
    kind: 'gasSpecies';
    /** Gas-species id (preferred reference). */
    speciesId?: number;
    /** Gas-species name (fallback when `speciesId` is unset). */
    name?: string;
}

/** Pressure value: a constant, a callable over any subset of `{x, t, T}`, or a live gas-species pressure. */
export type FestimPressureValue = number | FestimTCallableValue | FestimCallableValue | FestimGasSpeciesPressure;

/** Boundary-condition value: a constant number, a time-only callable, or a generic callable. */
export type FestimBCValue = number | FestimTCallableValue | FestimCallableValue;

/** Boundary-condition definition (Dirichlet/fixed-T, flux, Henry/Sievert, outflow, surface-reaction). */
export interface FestimBoundaryCondition {
    /** Unique boundary-condition id. */
    id: number;
    /** Boundary-condition class. */
    kind:
        'fixed-concentration' | 'fixed-temperature' | 'particle-flux' | 'heat-flux' | 'henry' | 'sievert' | 'outflow' | 'surface-reaction';
    /** Human-readable name. */
    name?: string;
    /** Target surface subdomain id. */
    subdomainId?: number;
    /** Target surface subdomain id (alias of `subdomainId`; takes precedence when both are set). */
    surfaceId?: number;
    /** Applied value (Dirichlet/fixed-T and flux BCs). */
    value?: FestimBCValue;
    /** Target species id. */
    speciesId?: number;
    /** Reactant species ids (surface-reaction BCs only). */
    reactantIds?: number[];
    /** Reactant species ids (alias of `reactantIds` for surface-reaction BCs). */
    speciesIds?: number[];
    /** Weak (Nitsche) enforcement flag (Dirichlet and pressure-driven BCs). */
    enforceWeakly?: boolean;
    /** Dimensionless penalty for weak enforcement (~10-100). */
    penalty?: number;
    /** Henry pre-exponential `H_0` (m^-3/Pa, henry BCs only). */
    h0?: number;
    /** Henry activation energy `E_H` (eV, henry BCs only). */
    eH?: number;
    /** Sievert pre-exponential `S_0` (m^-3 Pa^-0.5, sievert BCs only). */
    s0?: number;
    /** Sievert activation energy `E_S` (eV, sievert BCs only). */
    eS?: number;
    /** Gas pressure (Pa, pressure-driven BCs only: constant, callable over `{x, t, T}`, or a live gas-species pressure). */
    pressure?: FestimPressureValue;
    /** Gas pressure for surface kinetics (Pa, surface-reaction BCs only: constant, `t`-only callable, or a live gas-species pressure). */
    gasPressure?: FestimPressureValue;
    /** Surface adsorption pre-exponential `k_r0` (surface-reaction BCs only). */
    kR0?: number;
    /** Surface adsorption activation energy `E_kr` (eV, surface-reaction BCs only). */
    eKr?: number;
    /** Surface adsorption activation energy `E_kr` (alias of `eKr`). */
    eKR?: number;
    /** Surface desorption pre-exponential `k_d0` (surface-reaction BCs only). */
    kD0?: number;
    /** Surface desorption activation energy `E_kd` (eV, surface-reaction BCs only). */
    eKd?: number;
    /** Surface desorption activation energy `E_kd` (alias of `eKd`). */
    eKD?: number;
}

// ============================================================================
// Temperature
// ============================================================================

/** Temperature definition for the hydrogen problem (exactly at most one entry). */
export interface FestimTemperatureDefinition {
    /** Unique temperature-definition id. */
    id: number;
    /**
     * Analytic constant, `x`+`t` callable, conditional step (`ufl.conditional`),
     * generic expression, checkpoint import, or steady heat handoff. Spatial
     * expressions must use `ufl` operators (not numpy / Python `if`).
     */
    kind: 'constant' | 'xt' | 'conditional' | 'expression' | 'checkpoint' | 'heat-handoff';
    /** Constant temperature (K, `constant` kind only). */
    value?: number;
    /** Callable expression body (`xt`, `conditional`, and `expression` kinds only). */
    expr?: string;
    /** Callable arguments (any subset of `x`, `t`; temperature callables do not use `T`). */
    args?: Array<'x' | 't' | 'T'>;
    /** Checkpoint file for `read_function_from_file` (project-relative, `checkpoint` kind only). */
    file?: string;
    /** Stored function name for `read_function_from_file` (`f` for the heat solution). */
    checkpointName?: string;
    /** Stored timestamp for `read_function_from_file`. */
    checkpointTimestamp?: number;
    /** Storage backend for `read_function_from_file` (`adios2` for `.bp`, `h5py` for `.h5`). */
    checkpointBackend?: FestimCheckpointBackend;
    /** Function-space family for `read_function_from_file` (must match the written space). */
    checkpointFamily?: string;
    /** Function-space order for `read_function_from_file` (must match the written space). */
    checkpointOrder?: number;
    /** Rebuild the imported temperature on this mesh id. */
    checkpointMeshId?: number;
    /** Format of the export that wrote the checkpoint file (`checkpoint` required; visualisation formats are refused). */
    checkpointSourceFormat?: string;
    /** Heat-problem id supplying `T` for the steady handoff (`heat-handoff` kind only). */
    heatProblemId?: number;
}

// ============================================================================
// Settings
// ============================================================================

/** Adaptive stepsize controller (`Stepsize`). */
export interface FestimStepsize {
    /** Initial timestep (s). */
    initialValue: number;
    /** Growth factor (adaptive only when `> 1`). */
    growthFactor?: number;
    /** Cutback factor (adaptive only when `0 < value < 1`). */
    cutbackFactor?: number;
    /** Target Newton iterations (adaptive only when set). */
    targetNbIterations?: number;
    /** Maximum timestep (s, constant or a `t`-only callable). */
    maxStepsize?: number | FestimTCallableValue;
    /** Export/reaction milestones (s; sorted, unique, positive). */
    milestones?: number[];
    /** Relative tolerance for matching a milestone time (`numpy.isclose` rtol; must be > 0). */
    milestoneTolerance?: number;
}

/** Solver settings for one problem (`Settings`). */
export interface FestimSettings {
    /** Absolute tolerance (constant, or a `t`-only callable of time). */
    atol: number | FestimTCallableValue;
    /** Relative tolerance (constant, or a `t`-only callable of time). */
    rtol: number | FestimTCallableValue;
    /** Maximum nonlinear iterations. */
    maxIterations: number;
    /** Whether the problem is transient (requires `finalTime` + `stepsize`). */
    transient: boolean;
    /** Final time (s, transient problems only). */
    finalTime?: number;
    /** Finite-element degree (immobile-species element is `elementImmobile`). */
    elementDegree: number;
    /** Immobile-species element (`CG` by default; `DG` supported; `P` normalizes to `CG`). */
    elementImmobile?: 'DG' | 'CG' | 'P';
    /** Convergence criterion (`residual` by default, `incremental` supported). */
    convergenceCriterion: 'residual' | 'incremental';
    /** Adaptive stepsize controller. */
    stepsize: FestimStepsize;
    /** Absolute tolerance (s) for matching export times (`export_time_atol`, default 0). */
    exportTimeAtol?: number;
    /** Relative tolerance against the current time for matching export times (`export_time_rtol`, default 1e-5). */
    exportTimeRtol?: number;
    /** Whether to show the progress bar (streamed log tail). */
    showProgressBar: boolean;
    /** Curated PETSc options passthrough (SNES tolerances still come from `Settings`). */
    petscOptions: Record<string, string | number | boolean>;
    /** DOLFINx log level (`INFO` by default, `DEBUG` for solver troubleshooting). */
    logLevel?: 'INFO' | 'DEBUG';
}

/** Maximum local MPI process count accepted by the project run configuration. */
export const FESTIM_MAX_MPI_PROCESSES = 128;

/** Maximum number of recorded run summaries kept in a project (oldest entries drop first). */
export const FESTIM_MAX_RUN_HISTORY = 20;

/** Maximum derived series kept on one recorded run (chart readability, not a physics limit). */
export const FESTIM_MAX_RUN_DERIVED_SERIES = 4;

/**
 * Project-level run configuration (orchestration metadata, never FESTIM
 * `Settings`). `processes: 1` is a plain Python launch; `processes > 1`
 * wraps the script in `mpirun -np N` and enables the parallel guards.
 */
export interface FestimRunConfig {
    /** Local MPI process count (default 1, capped at {@link FESTIM_MAX_MPI_PROCESSES}). */
    processes?: number;
    /** MPI host list passed as `--host a,b` when non-empty (trimmed, unique). */
    hosts?: string[];
}

/**
 * Trim, drop empty entries, and deduplicate an MPI host list.
 * @param value - Candidate host list.
 * @returns The normalized host names in first-seen order.
 */
export function normalizeFestimHosts(value: unknown): string[] {
    if (!Array.isArray(value)) {
        return [];
    }
    const hosts: string[] = [];
    for (const entry of value) {
        if (typeof entry !== 'string') {
            continue;
        }
        const trimmed = entry.trim();
        if (trimmed.length > 0 && !hosts.includes(trimmed)) {
            hosts.push(trimmed);
        }
    }
    return hosts;
}

/**
 * Normalize a project run configuration: a missing or invalid process count
 * falls back to 1, an excessive count caps at {@link FESTIM_MAX_MPI_PROCESSES},
 * and hosts are trimmed and deduplicated.
 * @param value - Candidate run configuration.
 * @returns The normalized run configuration.
 */
export function normalizeFestimRunConfig(value: unknown): FestimRunConfig {
    const record = typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
    const rawProcesses = record['processes'];
    let processes = 1;
    if (typeof rawProcesses === 'number' && Number.isInteger(rawProcesses) && rawProcesses >= 1) {
        processes = Math.min(FESTIM_MAX_MPI_PROCESSES, rawProcesses);
    }
    const hosts = normalizeFestimHosts(record['hosts']);
    return hosts.length > 0 ? { processes, hosts } : { processes };
}

/**
 * One export summary row recorded from a successful run. This is the durable
 * comparison snapshot: values, units, sample counts, and resolved targets, but
 * never artifact paths or raw field data.
 */
export interface FestimRunHistoryRow {
    /** Authoring export id the row was built from. */
    exportId: number;
    /** Export kind as authored (`SurfaceFlux`, `TotalVolume`, ...). */
    kind: string;
    /** Human-readable row title: the export name, otherwise the kind label. */
    label: string;
    /** Value unit for the kind, when the kind has a known unit. */
    unit?: string;
    /** CSV basename written by the run (never a path). */
    filename?: string;
    /** Last finite value in the file. */
    latest?: number;
    /** Smallest finite value in the file. */
    min?: number;
    /** Largest finite value in the file. */
    max?: number;
    /** Number of data rows that carry at least one finite value. */
    rows: number;
    /** Resolved surface/volume name, or the filename fallback for an unnamed target. */
    target?: string;
}

/**
 * One CSV source recorded with a run-level derived series. `name` is the
 * identifier used inside the expression; `filename` stays a basename so the
 * series survives moving the run directory.
 */
export interface FestimRunHistoryDerivedSource {
    /** Authored export id when the CSV belongs to one. */
    exportId?: number;
    /** Identifier used in the expression (`left_flux`). */
    name: string;
    /** Human-readable source label (export name or CSV title). */
    label?: string;
    /** Column title for a multi-column CSV. */
    column?: string;
    /** CSV basename written by the run (never a path). */
    filename: string;
}

/**
 * One named derived series recorded with a run. The expression is reproducible
 * from `sources` and the stored summary keeps the run report useful even after
 * the CSV artifacts are gone. Values are post-processing only: nothing here is
 * emitted into `model.py`.
 */
export interface FestimRunHistoryDerivedSeries {
    /** Positive id unique within the recorded run. */
    id: number;
    /** User-facing series name. */
    name: string;
    /** Explicit or suggested unit. */
    unit?: string;
    /** Bounded arithmetic expression over the source identifiers. */
    expression: string;
    /** CSV sources referenced by the expression. */
    sources: FestimRunHistoryDerivedSource[];
    /** Last evaluated value. */
    latest?: number;
    /** Smallest evaluated value. */
    min?: number;
    /** Largest evaluated value. */
    max?: number;
    /** Number of aligned samples evaluated. */
    samples: number;
    /** Whether the source grids matched exactly or were linearly interpolated. */
    alignment?: 'exact' | 'interpolated';
}

/**
 * One recorded run summary. Entries are append-only within a session, capped at
 * {@link FESTIM_MAX_RUN_HISTORY}, and carry an optional human label (for example
 * `coarse`, `medium`, `fine`) for manual mesh-convergence comparison.
 */
export interface FestimRunHistoryEntry {
    /** Unique positive id within the history. */
    id: number;
    /** Record timestamp (ISO 8601). */
    recordedAt: string;
    /** User label for the mesh/run (for example `coarse`). */
    label?: string;
    /** Hydrogen-problem final time at record time (s). */
    finalTime?: number;
    /** MPI process count used by the run. */
    processes?: number;
    /** Export summary rows captured after the run. */
    rows: FestimRunHistoryRow[];
    /** Named post-processing series saved with this run (run-level only). */
    derivedSeries?: FestimRunHistoryDerivedSeries[];
}

/**
 * Positive, sorted, deduplicated milestone times. Non-positive and non-finite
 * entries are dropped; validation reports them on authored state.
 * @param values - Candidate milestone list.
 * @returns The normalized milestone times in ascending order.
 */
export function normalizeFestimMilestones(values: unknown): number[] {
    if (!Array.isArray(values)) {
        return [];
    }
    const unique = new Set<number>();
    for (const value of values) {
        if (isFiniteNumber(value) && value > 0) {
            unique.add(value);
        }
    }
    return [...unique].sort((a, b) => a - b);
}

/**
 * Whether the stepsize controller has any adaptive input (growth, cutback, or
 * target Newton iterations). Mirrors `F.Stepsize.adaptive`.
 * @param stepsize - Stepsize controller.
 * @returns True when any adaptive input is set.
 */
export function isAdaptiveFestimStepsize(stepsize: FestimStepsize | undefined): boolean {
    return (
        stepsize !== undefined &&
        (isFiniteNumber(stepsize.growthFactor) || isFiniteNumber(stepsize.cutbackFactor) || isFiniteNumber(stepsize.targetNbIterations))
    );
}

/**
 * Whether the controller can carry milestones. FESTIM raises at construction
 * unless both growth and cutback factors are set.
 * @param stepsize - Stepsize controller.
 * @returns True when growth and cutback factors are both set.
 */
export function supportsFestimMilestones(stepsize: FestimStepsize | undefined): boolean {
    return stepsize !== undefined && isFiniteNumber(stepsize.growthFactor) && isFiniteNumber(stepsize.cutbackFactor);
}

/**
 * Milestones emitted into `F.Stepsize`: authored milestones plus every export
 * `times` entry, sorted and deduplicated. Export times are registered only
 * when the controller is adaptive (both factors set), because FESTIM refuses
 * milestones on a non-adaptive controller.
 * @param stepsize - Stepsize controller.
 * @param exports - Export collection carrying optional `times`.
 * @returns Sorted, unique, positive milestones.
 */
export function mergeFestimMilestones(
    stepsize: FestimStepsize | undefined,
    exports: ReadonlyArray<Pick<FestimExport, 'times'>> | undefined
): number[] {
    const values: number[] = [...(stepsize?.milestones ?? [])];
    if (supportsFestimMilestones(stepsize)) {
        for (const entry of exports ?? []) {
            if (Array.isArray(entry.times)) {
                values.push(...entry.times);
            }
        }
    }
    return normalizeFestimMilestones(values);
}

/** Sorted, unique, finite, positive export times (`times=[]` means every step, so it normalizes to no entries). */
export function normalizeFestimExportTimes(times: readonly number[] | undefined): number[] {
    if (!Array.isArray(times)) {
        return [];
    }
    const unique = new Set<number>();
    for (const time of times) {
        if (typeof time === 'number' && Number.isFinite(time) && time > 0) {
            unique.add(time);
        }
    }
    return [...unique].sort((left, right) => left - right);
}

/**
 * Adjacent export times that FESTIM's time matcher (`numpy.isclose`, `atol + rtol*|t|`)
 * would treat as the same step. The later time of each pair is the one dropped by the
 * matcher, so the comparison follows `isclose`'s `abs(a-b) <= atol + rtol*abs(b)`.
 */
export function nearDuplicateFestimExportTimes(times: readonly number[] | undefined, atol = 0, rtol = 1e-5): Array<[number, number]> {
    const sorted = normalizeFestimExportTimes(times);
    const pairs: Array<[number, number]> = [];
    for (let index = 1; index < sorted.length; index += 1) {
        const previous = sorted[index - 1];
        const current = sorted[index];
        if (Math.abs(previous - current) <= atol + rtol * Math.abs(current)) {
            pairs.push([previous, current]);
        }
    }
    return pairs;
}

/**
 * Whether an expression body is non-empty and uses only `t` (no spatial `x`
 * or temperature `T` reference).
 * @param expr - Python expression body.
 * @returns True for a usable time-only expression.
 */
export function isTimeOnlyFestimExpression(expr: string): boolean {
    const trimmed = expr.trim();
    return trimmed.length > 0 && !/\b[xXT]\b/.test(trimmed);
}

/**
 * Drift velocity field for an advection term. `fem-function` is an uploaded
 * DOLFINx `fem.Function` (multivalue field over the ambient dimension) read
 * with `read_function_from_file`; the optional `checkpoint` descriptor carries
 * the stored name/timestamp/backend/family/order and the model mesh used for
 * interpolation. `callable-t` is `callable(t) -> fem.Function` with exactly
 * the `(t,)` signature (an `x`-bearing callable is refused); `expression` is a
 * static spatial field with one scalar expression per ambient dimension. A
 * constant numeric vector literal such as `[0.001, 0.0]` is accepted and both
 * generators emit a constant `fem.Function` on the problem mesh for it.
 *
 * `expression` requires a 2D or 3D mesh (1D advection is not supported), one
 * component per mesh dimension, and `args` fixed to `('x',)`. The components
 * are interpolated on the model mesh, so they are static: a `t` reference is
 * refused, and time dependence stays on `callable-t`.
 */
export interface FestimVelocityField {
    /** Velocity source kind. */
    kind: 'fem-function' | 'callable-t' | 'expression';
    /** Uploaded velocity field file (`fem-function` only; checkpoint takes precedence). */
    filename?: string;
    /** Checkpoint import metadata for an uploaded velocity (`fem-function` only). */
    checkpoint?: FestimCheckpointImport;
    /** Callable body for `callable-t` (`lambda t:` body without the prefix). */
    expr?: string;
    /** Callable arguments (`callable-t` exactly `['t']`; `expression` exactly `['x']`). */
    args?: Array<'t' | 'x'>;
    /** One scalar spatial expression per ambient dimension (`expression` only). */
    components?: string[];
}

// ============================================================================
// Exports
// ============================================================================

/**
 * Export definition (field file or derived-quantity series). Supported kinds:
 * volume (`TotalVolume`, `AverageVolume`, `MaximumVolume`, `MinimumVolume`),
 * surface (`SurfaceFlux`, `TotalSurface`, `AverageSurface`, `MaximumSurface`,
 * `MinimumSurface`), custom (`CustomQuantity`, `CustomFieldExport`,
 * `ReactionRateExport`), `Profile1D`, `SpeciesExport`, `TemperatureExport`.
 * `GasPressure` writes an enclosure gas species' live pressure (requires an
 * enclosure and the discontinuous problem family).
 */
export interface FestimExport {
    /** Unique export id. */
    id: number;
    /** Export class (field file, derived quantity, profile, gas pressure). */
    kind: string;
    /** Human-readable name. */
    name?: string;
    /** Output filename (field files and derived series only). */
    filename?: string;
    /** Target species id (volume/surface quantities, `Profile1D`, `SpeciesExport`). */
    speciesId?: number;
    /** Target species ids (custom quantities and custom fields). */
    speciesIds?: number[];
    /** Target subdomain id (`Profile1D`, `SpeciesExport`, custom quantities). */
    subdomainId?: number;
    /** Target volume subdomain id (volume quantities, custom quantities). */
    volumeId?: number;
    /** Target surface subdomain id (surface quantities). */
    surfaceId?: number;
    /** Target reaction id (`ReactionRateExport` only). */
    reactionId?: number;
    /** Rate direction (`ReactionRateExport` only: `both`, `forward`, `backward`). */
    direction?: 'both' | 'forward' | 'backward';
    /** Callable expression body (`CustomQuantity`, `CustomFieldExport`). */
    expression?: string;
    /** Custom-quantity argument names (`A`/`B`/species names, `n`, `T`, `D`, `D_<species>`, `x`, `t`). */
    customArgs?: string[];
    /** Field format for field files (`vtx`, `vtkhdf`, `xdmf`, `checkpoint`). */
    format?: string;
    /** Export times (s). */
    times?: number[];
    /** CSV title for derived quantities. */
    title?: string;
}

// ============================================================================
// Enclosures, Interfaces, Drift Terms
// ============================================================================

/**
 * Gas species: one partial-pressure unknown of the problem, living in exactly
 * one enclosure. The pressure is solved in a real function space (a single
 * global degree of freedom), so enclosures require a discontinuous problem.
 */
export interface FestimGasSpecies {
    /** Unique gas-species id. */
    id: number;
    /** Gas-species name (unique within the project). */
    name: string;
    /** Partial pressure at `t = 0` (Pa). */
    initialPressure?: number;
}

/** Opening value: a constant or a time-only callable (the enclosure is a scalar balance). */
export type FestimOpeningValue = number | FestimTCallableValue | FestimCallableValue;

/** Pump opening: vacuum with a pumping speed (m^3/s, positive means gas leaving to vacuum). */
export interface FestimPumpOpening {
    /** Opening kind. */
    kind: 'pump';
    /** Pumping speed (m^3/s, constant or `callable(t)`). */
    pumpingSpeed?: FestimOpeningValue;
    /** Gas-species ids this opening applies to (empty means every species of the enclosure). */
    speciesIds?: number[];
}

/** Reservoir opening: external reservoir held at a fixed pressure. */
export interface FestimReservoirOpening {
    /** Opening kind. */
    kind: 'reservoir';
    /** Conductance (m^3/s, constant or `callable(t)`). */
    conductance?: FestimOpeningValue;
    /** Reservoir pressure (Pa, constant or `callable(t)`). */
    pressure?: FestimOpeningValue;
    /** Gas-species ids this opening applies to (empty means every species of the enclosure). */
    speciesIds?: number[];
}

/** Prescribed flow-rate opening: directly imposed particle flow (particles/s, positive into the enclosure). */
export interface FestimPrescribedFlowRateOpening {
    /** Opening kind. */
    kind: 'prescribed-flow-rate';
    /** Flow rate into the enclosure (particles/s, constant or `callable(t)`; negative removes particles). */
    flowRate?: FestimOpeningValue;
    /** Gas-species ids this opening applies to (empty means every species of the enclosure). */
    speciesIds?: number[];
}

/**
 * Enclosure-connection opening: couples two gas species, one in each of two
 * enclosures. Declared on one enclosure only; the mirrored term is added to
 * the partner enclosure automatically when the problem is initialised.
 */
export interface FestimEnclosureConnectionOpening {
    /** Opening kind. */
    kind: 'enclosure-connection';
    /** Conductance of the connection (m^3/s, constant or `callable(t)`). */
    conductance?: FestimOpeningValue;
    /** Connected gas-species ids (exactly two, one in each connected enclosure). */
    speciesIds?: number[];
}

/** Enclosure opening. */
export type FestimOpening = FestimPumpOpening | FestimReservoirOpening | FestimPrescribedFlowRateOpening | FestimEnclosureConnectionOpening;

/**
 * One contact surface of an enclosure. An entry with an explicit `area` is the
 * dict form (`{surface: area}`); a plain list of `surfaceId`s is the list form
 * (area `1.0` each), accepted only where the mesh fully measures the area
 * (3D Cartesian, 2D cylindrical, 1D spherical).
 */
export interface FestimEnclosureSurface {
    /** Contact surface subdomain id. */
    surfaceId: number;
    /** Physical area or missing extent for the surface (m^2, m, or m^3 handling per coordinate system). */
    area?: number;
}

/**
 * Gas enclosure definition (discontinuous problems only; real function spaces
 * need a dolfinx build with real elements). Each gas species in the enclosure
 * evolves as `dP/dt = k T / V * (sum_Gamma A_Gamma * integral phi + sum_openings Q)`
 * with `P` a single global degree of freedom.
 */
export interface FestimEnclosure {
    /** Unique enclosure id. */
    id: number;
    /** Human-readable name. */
    name?: string;
    /** Target volume subdomain id (legacy reference; ignored by the solver). */
    volumeId?: number;
    /** Enclosure volume (m^3, positive). */
    volume?: number;
    /** Inline gas species (each with its own pressure unknown). */
    species?: FestimGasSpecies[];
    /** Gas-species ids from the top-level `gasSpecies` collection (one per enclosure). */
    speciesIds?: number[];
    /** Gas temperature (K, constant or `callable(t)`; independent of the transport temperature). */
    temperature?: FestimOpeningValue;
    /** Contact surfaces in dict form (each entry carries its physical area). */
    surfaces?: FestimEnclosureSurface[];
    /** Contact surface ids in list form (area `1.0` each; fully measured meshes only). */
    surfaceIds?: number[];
    /** Contact surfaces in dict form: surface id to area or missing extent. */
    surfaceAreas?: Record<number, number>;
    /** Openings of the enclosure (scalar mass-balance terms). */
    openings?: FestimOpening[];
    /** Gas constant relating pressure to density (`k_B_SI` for particles/m^3, `R` for mol/m^3). */
    gasConstant?: 'k_B_SI' | 'R';
}

/** Hydrogen problem kind: continuous on one mesh, or discontinuous with per-subdomain spaces and enclosures. */
export type FestimProblemKind = 'continuous' | 'discontinuous';

/**
 * Discontinuous-problem entry (stub). The discontinuous problem supplies
 * per-subdomain function spaces and hosts enclosures; interfaces and manifolds
 * live in the same problem family. Kept minimal so enclosure gating can be
 * authored before the full problem editor.
 */
export interface FestimDiscontinuousProblem {
    /** Unique discontinuous-problem id. */
    id: number;
    /** Human-readable name. */
    name?: string;
}

/**
 * Runtime capability probe for the execution environment. Probed in the
 * Python environment (real function spaces need a dolfinx build with real
 * elements); never version-string parsed in the schema. `undefined` means the
 * probe is unknown and gating is deferred to run time.
 */
export interface FestimRuntimeCapabilities {
    /** Whether the environment provides real function spaces for enclosure pressures. */
    hasRealFunctionSpace?: boolean;
}

/** Interface mode (LTE local-equilibrium coupling or finite-rate reaction). */
export type FestimInterfaceMode = 'lte' | 'reaction';
/** Interface definition (LTE penalty/Nitsche coupling or interface-reaction kinetics). */
export interface FestimInterface {
    /** Unique interface id (facet-unique). */
    id: number;
    /** Human-readable name. */
    name?: string;
    /** Coupled subdomain ids (exactly two). */
    subdomains?: number[];
    /** Coupling method (penalty/Nitsche for LTE; unused for reactions). */
    method?: 'penalty' | 'nitsche';
    /** Penalty term (penalty method only). */
    penaltyTerm?: number;
    /** Coupling mode (defaults to `lte`). */
    mode?: FestimInterfaceMode;
    /** Forward rate constant `k_plus` (reaction mode only). */
    kPlus?: number;
    /** Backward rate constant `k_minus` (reaction mode only). */
    kMinus?: number;
    /** Reactant species ids (must live in the first subdomain; duplicates allowed for stoichiometry). */
    reactants?: number[];
    /** Product species ids (must live in the second subdomain; duplicates allowed). */
    products?: number[];
}

/** Drift class (`SoretTerm`, `ElectromigrationTerm`, `AdvectionTerm`, or `StressDriftTerm`). */
export type FestimDriftKind = 'soret' | 'electromigration' | 'advection' | 'stress';

/** Drift-term definition (Soret, electromigration, advection, or stress; assembled in divergence form). */
export interface FestimDriftTerm {
    /** Unique drift-term id. */
    id: number;
    /** Drift class. */
    kind: FestimDriftKind;
    /** Human-readable name. */
    name?: string;
    /** Species id this term applies to. */
    speciesId?: number;
    /** Target volume subdomain id (the DOLFINx volume the drift acts on). */
    subdomainId?: number;
    /** Heat of transport in eV (Soret only; the term vanishes for a uniform temperature). */
    qStar?: number | FestimCallableValue;
    /** Charge number `z` (electromigration only; the term vanishes for a uniform potential). */
    charge?: number;
    /** Electric potential `φ` (V, electromigration only; constant or `x`/`t`/`T` callable). */
    potential?: number | FestimCallableValue;
    /** Velocity field (advection only; uploaded `fem.Function` or exactly-`(t,)` callable). */
    velocity?: FestimVelocityField | FestimCallableValue;
    /** Advection velocity magnitude `|v|` (m/s, for the cell Peclet `Pe = |v|h/D` refinement advisory). */
    velocityMagnitude?: number;
    /** Partial molar volume `V_H` (m3/mol, stress only; constant or `x`/`t`/`T` callable; `0` is inert). */
    partialMolarVolume?: number | FestimCallableValue | FestimTCallableValue;
    /** Hydrostatic stress `σ_h` (Pa, positive in tension, stress only; constant or `x`/`t`/`T` callable; uniform stress is inert). */
    hydrostaticStress?: number | FestimCallableValue | FestimTCallableValue;
}

// ============================================================================
// Heat and Coupled Problems
// ============================================================================

/**
 * Standalone heat-transfer problem definition (at most one entry). The
 * problem uses a hard-coded degree-1 element (read-only); materials need
 * `thermalConductivity` always and `density`/`heatCapacity` when transient.
 */
export interface FestimHeatProblem {
    /** Unique heat-problem id. */
    id: number;
    /** Human-readable name. */
    name?: string;
    /** Heat-problem solver settings. */
    settings?: FestimSettings;
    /** Whether the heat problem is transient. */
    transient?: boolean;
    /** Final time (s, transient heat problems only). */
    finalTime?: number;
    /** Hand the solved `T` to the hydrogen problem on the same mesh (steady handoff). */
    handoff?: boolean;
}

/**
 * Coupled heat + hydrogen problem definition (at most one entry). Both
 * problems are transient with equal final times; the coupled step is
 * `dt = min(dt_heat, dt_hydrogen)`. Non-matching meshes transfer `T` with
 * `nmm_interpolate`. Discontinuous / change-of-variable problems are refused.
 */
export interface FestimCoupledProblem {
    /** Unique coupled-problem id. */
    id: number;
    /** Human-readable name. */
    name?: string;
    /** Whether the two problems use non-matching meshes (interpolated `T`). */
    nonMatchingMeshes?: boolean;
    /** Common final time (s, when both problems share one clock). */
    finalTime?: number;
    /** Heat-problem final time (s). */
    heatFinalTime?: number;
    /** Hydrogen-problem final time (s). */
    hydrogenFinalTime?: number;
    /** Heat-problem stepsize controller. */
    heatStepsize?: FestimStepsize;
    /** Hydrogen-problem stepsize controller. */
    hydrogenStepsize?: FestimStepsize;
    /** Heat-problem solver settings. */
    heatSettings?: FestimSettings;
    /** Hydrogen-problem solver settings. */
    hydrogenSettings?: FestimSettings;
    /** Hand the solved `T` to the hydrogen problem on the same mesh (steady handoff). */
    steadyHandoff?: boolean;
}

// ============================================================================
// CFD Field Import
// ============================================================================

export interface FestimCfdProducer {
    project: string;
    runId: string;
    timeId: string;
    meshSha256: string;
    heating?: {
        statepoint: string;
        tallyId: number;
        score: string;
        sourceRate: number;
    };
}

/**
 * Same-mesh CFD field import provenance (at most one entry). The CFD mesh is
 * `mesh[0]`; its volume/facet XDMF pair and one HDF5 checkpoint supply the
 * velocity, temperature, source, and `D_eff` fields. The import never runs
 * OpenFOAM at FESTIM run time.
 */
export interface FestimCfdImport {
    producer?: FestimCfdProducer;
    /** Unique id. */
    id: number;
    /** Project-relative `.foam` path. */
    casePath: string;
    /** Source time selected in the case. */
    sourceTime: number;
    /** Optional OpenFOAM region. */
    region?: string;
    /** Single cell type. */
    cellType: 'hexahedron' | 'tetrahedron';
    /** Cell count. */
    cellCount: number;
    /** Project-relative XDMF volume/facet pair. */
    meshFile: string;
    facetFile: string;
    /** Project-relative HDF5 checkpoint. */
    checkpointFile: string;
    /** Checkpoint names. */
    fields: {
        velocity: 'U';
        temperature: 'T';
        turbulentViscosity: 'nut';
        source?: string;
        diffusivity: 'D_eff';
    };
    /** Imported source mapping (when a source was selected). */
    source?: {
        kind: 'particle' | 'heat';
        name: string;
        unit: string;
        scale: number;
        speciesId?: number;
        volumeId?: number;
    };
    /** Diffusivity mapping (always set by an import). */
    diffusivity: {
        materialId: number;
        speciesId: number;
        turbulentSchmidtNumber: number;
        stabilizationDelta: number;
        includeStabilization: boolean;
    };
    /** Boundary patches read from the case. */
    patches: CfdPatch[];
    /** ISO timestamp. */
    importedAt: string;
}

/** First (and only) CFD import, or `undefined` when the case was not imported. */
export function cfdImportOf(state: Pick<FestimState, 'cfd'>): FestimCfdImport | undefined {
    return (Array.isArray(state.cfd) ? state.cfd[0] : undefined) ?? undefined;
}

// ============================================================================
// Complete State
// ============================================================================

/**
 * The complete FESTIM simulation state. Required collections start empty
 * except `settings`, and optional sections stay absent until authored, so a
 * fresh project is valid as a placeholder and each physics section only adds
 * its own entries.
 */
export interface FestimState {
    /** Project metadata. */
    metadata: FestimProjectMetadata;
    /** Display-only unit preferences (never stored in generated Python; stored numbers stay canonical). */
    displayUnits?: FestimDisplayUnits;
    /** Mesh definitions (empty, single-mesh, or disconnected 1D blocks). */
    mesh: FestimMesh[];
    /** Volume and surface subdomains. */
    subdomains: FestimSubdomain[];
    /** Materials. */
    materials: FestimMaterial[];
    /** Species (mobile and immobile). */
    species: FestimSpecies[];
    /** Implicit species (trap sites; never listed in `model.species`). */
    implicitSpecies?: FestimImplicitSpecies[];
    /** Traps (McNabb-Foster convenience, one per volume for multi-material). */
    traps?: FestimTrap[];
    /** Reactions (Arrhenius, generic, base, decay). */
    reactions: FestimReaction[];
    /** Particle and heat sources. */
    sources: FestimSource[];
    /** Initial conditions. */
    initialConditions: FestimInitialCondition[];
    /** Boundary conditions. */
    boundaryConditions: FestimBoundaryCondition[];
    /** Temperature definitions (at most one entry). */
    temperature: FestimTemperatureDefinition[];
    /** Solver settings. */
    settings: FestimSettings;
    /** Project-level run configuration (MPI processes and optional hosts; orchestration metadata, not FESTIM `Settings`). */
    run?: FestimRunConfig;
    /** Recorded run summaries for manual mesh-convergence comparison (no paths or raw fields; capped at 20). */
    runHistory?: FestimRunHistoryEntry[];
    /** Exports and post-processing. */
    exports: FestimExport[];
    /** Hydrogen problem kind authored in Settings: continuous by default, or discontinuous with per-subdomain spaces and enclosures. */
    problemKind?: FestimProblemKind;
    /** Discontinuous-problem entries (at most one entry). */
    discontinuousProblem?: FestimDiscontinuousProblem[];
    /** Runtime capability probe (real function spaces for enclosure pressures). */
    runtimeCapabilities?: FestimRuntimeCapabilities;
    /** Gas species (top-level pressure unknowns; each lives in one enclosure). */
    gasSpecies?: FestimGasSpecies[];
    /** Gas enclosures. */
    enclosures: FestimEnclosure[];
    /** Interfaces. */
    interfaces: FestimInterface[];
    /** Drift terms (Soret, electromigration, advection, stress). */
    driftTerms: FestimDriftTerm[];
    /** Deprecated alias of `driftTerms` (`advection_terms` accepted with a warning; canonical field is `driftTerms`). */
    advectionTerms?: FestimDriftTerm[];
    /** CAD selector to subdomain links (persisted so a remesh never rebinds physics). */
    regionLinks?: FestimRegionLink[];
    /** Source CAD document the mesh came from (display/source hint only; never emitted into model.py). */
    cadSource?: string;
    /** Standalone heat problems (at most one entry). */
    heatProblem: FestimHeatProblem[];
    /** Coupled heat + hydrogen problems (at most one entry). */
    coupledProblem: FestimCoupledProblem[];
    /** Same-mesh CFD field imports (at most one entry; absent means "not imported"). */
    cfd?: FestimCfdImport[];
}

// ============================================================================
// Project File
// ============================================================================

/**
 * Project file structure for saving and loading simulations.
 * Uses JSON format with schema versioning for migration support.
 */
export interface FestimProjectFile {
    /** Schema version. */
    version: string;
    /** Complete simulation state. */
    state: FestimState;
    /** Generated-file references for bi-directional sync. */
    fileSync?: {
        /** Generated `model.py` path (project-relative). */
        modelPy?: string;
        /** Generated `heat_model.py` path (project-relative). */
        heatModelPy?: string;
        /** Generated `coupled_model.py` path (project-relative). */
        coupledModelPy?: string;
    };
}

// ============================================================================
// Validation
// ============================================================================

/** Validation finding severity. */
export type FestimValidationSeverity = 'error' | 'warning' | 'info';

/** Validation finding. */
export interface FestimValidationIssue {
    /** Severity level. */
    severity: FestimValidationSeverity;
    /** State section the finding belongs to. */
    category:
        | 'mesh'
        | 'subdomains'
        | 'materials'
        | 'species'
        | 'implicitSpecies'
        | 'traps'
        | 'reactions'
        | 'sources'
        | 'initialConditions'
        | 'boundaryConditions'
        | 'temperature'
        | 'settings'
        | 'run'
        | 'exports'
        | 'enclosures'
        | 'interfaces'
        | 'driftTerms'
        | 'heatProblem'
        | 'coupledProblem'
        | 'general';
    /** Stable error code for documentation reference. */
    code?: string;
    /** Human-readable message. */
    message: string;
    /** Path to affected element in state. */
    path?: string;
    /** Suggested fix. */
    suggestion?: string;
}

/** Validation result. */
export interface FestimValidationResult {
    /** Whether state is valid. */
    valid: boolean;
    /** List of validation findings. */
    issues: FestimValidationIssue[];
    /** Summary counts. */
    summary: {
        errors: number;
        warnings: number;
        info: number;
    };
}

/** PETSc option keys that stay sourced from solver `Settings`, never from the passthrough. */
export const FESTIM_PETSC_SNES_KEYS: ReadonlySet<string> = new Set(['snes_atol', 'snes_rtol', 'snes_max_it']);

/**
 * Curated default `petsc_options` body (the upstream `_DEFAULT_PETSC_OPTS`
 * slice without the environment-dependent linear-solver selection and
 * without the SNES tolerance overrides, which stay sourced from `Settings`).
 * An empty passthrough is equivalent: the solver applies these defaults.
 */
export const FESTIM_DEFAULT_PETSC_OPTIONS: Readonly<Record<string, string | number | boolean>> = Object.freeze({
    snes_type: 'newtonls',
    snes_linesearch_type: 'none',
    snes_stol: 1.4901161193847656e-10,
    snes_divergence_tolerance: 'PETSC_UNLIMITED',
    ksp_type: 'preonly',
    pc_type: 'lu',
    snes_error_if_not_converged: true,
    ksp_error_if_not_converged: true
});

/** Curated PETSc solver presets. Selecting one replaces `settings.petscOptions`; the JSON editor still accepts overrides. */
export type FestimPetscPresetId = 'default' | '3d-amg' | 'coupled-fieldsplit';

/** One curated PETSc preset: a stable id, display label, purpose, and the emitted options body. */
export interface FestimPetscPreset {
    /** Stable preset id persisted only through its options (there is no preset schema field). */
    id: FestimPetscPresetId;
    /** Display label for the Settings picker. */
    label: string;
    /** One-sentence purpose shown under the picker. */
    purpose: string;
    /** PETSc option keys and values passed to `F.HydrogenTransportProblem(petsc_options=...)`. */
    options: Readonly<Record<string, string | number | boolean>>;
}

/**
 * Curated PETSc presets for the Settings tab. The default matches
 * {@link FESTIM_DEFAULT_PETSC_OPTIONS}; the 3D preset uses GAMG (boomeramg in
 * hypre builds); the coupled preset uses a Schur fieldsplit with one
 * boomeramg block per heat/hydrogen field. No preset carries SNES tolerance
 * keys, which always come from `Settings`.
 */
export const FESTIM_PETSC_PRESETS: Readonly<Record<FestimPetscPresetId, FestimPetscPreset>> = Object.freeze({
    default: Object.freeze({
        id: 'default',
        label: 'Default (direct LU)',
        purpose: 'Small and steady cases: Newton with a direct LU solve and no adaptive line search.',
        options: FESTIM_DEFAULT_PETSC_OPTIONS
    }),
    '3d-amg': Object.freeze({
        id: '3d-amg',
        label: '3D AMG (GAMG)',
        purpose: 'Large 3D meshes: GMRES with an algebraic multigrid preconditioner and Chebyshev smoothing.',
        options: Object.freeze({
            snes_type: 'newtonls',
            snes_linesearch_type: 'bt',
            snes_stol: 1.4901161193847656e-10,
            snes_divergence_tolerance: 'PETSC_UNLIMITED',
            snes_error_if_not_converged: true,
            ksp_type: 'gmres',
            ksp_rtol: 1e-8,
            ksp_max_it: 200,
            ksp_error_if_not_converged: true,
            pc_type: 'gamg',
            pc_gamg_type: 'agg',
            pc_gamg_agg_nsmooths: 1,
            pc_gamg_threshold: 0.02,
            mg_levels_ksp_type: 'chebyshev',
            mg_levels_ksp_max_it: 3,
            mg_levels_pc_type: 'jacobi'
        })
    }),
    'coupled-fieldsplit': Object.freeze({
        id: 'coupled-fieldsplit',
        label: 'Coupled fieldsplit (Schur)',
        purpose: 'Coupled heat + hydrogen blocks: a two-block Schur fieldsplit, each block preconditioned with boomeramg.',
        options: Object.freeze({
            snes_type: 'newtonls',
            snes_linesearch_type: 'bt',
            snes_stol: 1.4901161193847656e-10,
            snes_divergence_tolerance: 'PETSC_UNLIMITED',
            snes_error_if_not_converged: true,
            ksp_type: 'fgmres',
            ksp_rtol: 1e-8,
            ksp_max_it: 200,
            ksp_error_if_not_converged: true,
            pc_type: 'fieldsplit',
            pc_fieldsplit_type: 'schur',
            pc_fieldsplit_schur_fact_type: 'full',
            pc_fieldsplit_schur_precondition: 'selfp',
            fieldsplit_0_ksp_type: 'preonly',
            fieldsplit_0_pc_type: 'hypre',
            fieldsplit_0_pc_hypre_type: 'boomeramg',
            fieldsplit_0_pc_hypre_boomeramg_strong_threshold: 0.7,
            fieldsplit_1_ksp_type: 'preonly',
            fieldsplit_1_pc_type: 'hypre',
            fieldsplit_1_pc_hypre_type: 'boomeramg',
            fieldsplit_1_pc_hypre_boomeramg_strong_threshold: 0.7
        })
    })
});

/** Clone a curated preset's options body for `settings.petscOptions`. */
export function festimPetscPresetOptions(id: FestimPetscPresetId): Record<string, string | number | boolean> {
    return { ...FESTIM_PETSC_PRESETS[id].options };
}

/** Whether an authored PETSc options body is exactly one of the curated presets. */
export function matchFestimPetscPreset(
    options: Readonly<Record<string, string | number | boolean>> | undefined
): FestimPetscPresetId | 'custom' {
    if (options === undefined) {
        return 'custom';
    }
    for (const preset of Object.values(FESTIM_PETSC_PRESETS)) {
        const keys = Object.keys(preset.options);
        if (keys.length !== Object.keys(options).length) {
            continue;
        }
        if (keys.every((key) => options[key] === preset.options[key])) {
            return preset.id;
        }
    }
    return 'custom';
}

/**
 * Normalize an immobile-element choice to the canonical solver spelling.
 * `P` (and its `P→CG` documentation spelling) resolves to `CG`, matching the
 * solver's element setter which rewrites `P` to `CG`.
 * @param value - Candidate `elementImmobile` value.
 * @returns `DG` or `CG`, or undefined when the value is not supported.
 */
export function normalizeElementImmobile(value: unknown): 'DG' | 'CG' | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const compact = value
        .toUpperCase()
        .replace(/[\s_>-]+/g, '→')
        .replace(/→+/g, '→');
    if (compact === 'DG') {
        return 'DG';
    }
    if (compact === 'CG' || compact === 'P' || compact === 'P→CG') {
        return 'CG';
    }
    return undefined;
}

/** Default solver settings for a new project. */
export function createDefaultFestimSettings(): FestimSettings {
    return {
        atol: 1e10,
        rtol: 1e-10,
        maxIterations: 30,
        transient: false,
        elementDegree: 1,
        elementImmobile: 'CG',
        convergenceCriterion: 'residual',
        stepsize: { initialValue: 1.0, milestoneTolerance: 1e-5 },
        exportTimeAtol: 0,
        exportTimeRtol: 1e-5,
        showProgressBar: true,
        petscOptions: { ...FESTIM_DEFAULT_PETSC_OPTIONS }
    };
}

/**
 * Sorted, unique volume-subdomain ids. This is the vocabulary a species (or
 * implicit species) uses to restrict itself in a discontinuous problem.
 *
 * @param state - State carrying the subdomain collection.
 * @returns Volume ids in ascending order.
 */
export function volumeSubdomainIds(state: Pick<FestimState, 'subdomains'>): number[] {
    const ids = new Set<number>();
    for (const entry of state.subdomains ?? []) {
        if (entry.kind === 'volume' && Number.isInteger(entry.id) && entry.id !== 0) {
            ids.add(entry.id);
        }
    }
    return [...ids].sort((a, b) => a - b);
}

/** Create a default empty {@link FestimState} with solver-settings defaults. */
export function createDefaultFestimState(): FestimState {
    const now = new Date().toISOString();
    return {
        metadata: {
            version: FESTIM_STATE_SCHEMA_VERSION,
            name: 'Untitled FESTIM Project',
            created: now,
            modified: now
        },
        mesh: [],
        subdomains: [],
        materials: [],
        species: [],
        implicitSpecies: [],
        traps: [],
        reactions: [],
        sources: [],
        initialConditions: [],
        boundaryConditions: [],
        temperature: [],
        settings: createDefaultFestimSettings(),
        run: { processes: 1 },
        exports: [],
        enclosures: [],
        interfaces: [],
        driftTerms: [],
        heatProblem: [],
        coupledProblem: []
    };
}

/** Build a validation result from a finding list. */
function toValidationResult(issues: FestimValidationIssue[]): FestimValidationResult {
    const errors = issues.filter((issue) => issue.severity === 'error').length;
    const warnings = issues.filter((issue) => issue.severity === 'warning').length;
    const info = issues.filter((issue) => issue.severity === 'info').length;
    return { valid: errors === 0, issues, summary: { errors, warnings, info } };
}

/**
 * Check that every entry id is non-zero and unique within its collection.
 * Volume and surface subdomain namespaces are separate, so the check runs
 * per `kind` for subdomains and per collection for every other section.
 */
function checkIds(
    entries: Array<{ id?: number }>,
    path: string,
    category: FestimValidationIssue['category'],
    issues: FestimValidationIssue[]
): void {
    const seen = new Set<number>();
    for (const entry of entries) {
        if (typeof entry.id !== 'number' || !Number.isInteger(entry.id)) {
            issues.push({
                severity: 'error',
                category,
                code: 'missing-id',
                message: `Entry at ${path} is missing an integer id.`,
                path,
                suggestion: 'Assign a unique integer id.'
            });
            continue;
        }
        if (entry.id === 0) {
            issues.push({
                severity: 'error',
                category,
                code: 'zero-id',
                message: `Id 0 is reserved and cannot be used (${path}).`,
                path,
                suggestion: 'Use a non-zero unique id.'
            });
            continue;
        }
        if (seen.has(entry.id)) {
            issues.push({
                severity: 'error',
                category,
                code: 'duplicate-id',
                message: `Duplicate id ${entry.id} in ${path}.`,
                path: `${path}.${entry.id}`,
                suggestion: 'Make ids unique within the collection.'
            });
        } else {
            seen.add(entry.id);
        }
    }
}

/** Whether a value is a finite number. */
function isFiniteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

/** Whether a value is a time-only callable descriptor. */
function isTCallableValue(value: unknown): value is FestimTCallableValue {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return false;
    }
    const record = value as Record<string, unknown>;
    return record['kind'] === 'tCallable' && typeof record['expr'] === 'string';
}

/** Whether a time-only expression references the spatial coordinate or temperature. */
function containsSpatialOrThermalVariable(expr: string): boolean {
    return /\b[xT]\b/.test(expr);
}

/** Whether a value is a per-species map (record) rather than a single number. */
function isRecordValue(value: unknown): value is Record<string, number> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Whether a value is a generic callable descriptor (`callable`/`spatial`/`conditional` carrying an `expr`). */
function isCallableValue(value: unknown): value is FestimCallableValue {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return false;
    }
    const record = value as Record<string, unknown>;
    if (record['kind'] === undefined) {
        return typeof record['expr'] === 'string';
    }
    if (record['kind'] !== 'callable' && record['kind'] !== 'spatial' && record['kind'] !== 'conditional') {
        return false;
    }
    return typeof record['expr'] === 'string';
}

/** Whether a value is a live gas-species pressure reference. */
function isGasSpeciesPressure(value: unknown): boolean {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return false;
    }
    return (value as Record<string, unknown>)['kind'] === 'gasSpecies';
}

/**
 * Read one numeric field tolerating camelCase and snake_case spellings
 * (`k0`/`k_0`, `eK`/`E_k`, `p0`/`p_0`, …) so generated and hand-written
 * projects resolve to the same value.
 */
function numericField(entry: unknown, ...names: string[]): number | undefined {
    if (typeof entry !== 'object' || entry === null) {
        return undefined;
    }
    const record = entry as Record<string, unknown>;
    for (const name of names) {
        if (typeof record[name] === 'number' && Number.isFinite(record[name] as number)) {
            return record[name] as number;
        }
    }
    return undefined;
}

/** Read one value field (number or callable) tolerating camelCase and snake_case spellings. */
function valueField(entry: unknown, ...names: string[]): unknown {
    if (typeof entry !== 'object' || entry === null) {
        return undefined;
    }
    const record = entry as Record<string, unknown>;
    for (const name of names) {
        if (record[name] !== undefined) {
            return record[name];
        }
    }
    return undefined;
}

/** Callable arguments of a descriptor (`undefined` when not a callable). */
function callableArgs(value: unknown): string[] | undefined {
    if (!isCallableValue(value) && !isTCallableValue(value)) {
        return undefined;
    }
    const record = value as unknown as Record<string, unknown>;
    const args = record['args'];
    if (Array.isArray(args)) {
        return args.filter((arg): arg is string => typeof arg === 'string');
    }
    if (isTCallableValue(value)) {
        return ['t'];
    }
    return undefined;
}

/** Whether callable arguments stay within an allowed set. */
function argsWithin(value: unknown, allowed: string[]): boolean {
    const args = callableArgs(value);
    if (args === undefined) {
        return true;
    }
    return args.every((arg) => allowed.includes(arg));
}

/** Whether a callable's arguments are a non-empty subset of `{x, t, T}` (the pressure dispatch whitelist). */
function isSupportedPressureCallable(value: unknown): boolean {
    if (isTCallableValue(value)) {
        return !containsSpatialOrThermalVariable((value as FestimTCallableValue).expr);
    }
    if (!isCallableValue(value)) {
        return false;
    }
    const args = callableArgs(value);
    if (args !== undefined) {
        return args.length > 0 && args.every((arg) => arg === 'x' || arg === 't' || arg === 'T');
    }
    const expr = (value as FestimCallableValue).expr;
    return typeof expr === 'string' && expr.trim().length > 0;
}

/** Whether a callable expression body is a non-empty string. */
function callableExprOk(value: unknown): boolean {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return false;
    }
    const expr = (value as Record<string, unknown>)['expr'];
    return typeof expr === 'string' && expr.trim().length > 0;
}

/** Species ids referenced by a reaction (arrays win, singular ids are aliases). */
function reactionSides(reaction: FestimReaction): { reactants: number[]; products: number[] } {
    const record = reaction as unknown as Record<string, unknown>;
    const pickIds = (...names: string[]): number[] => {
        for (const name of names) {
            const raw = record[name];
            if (Array.isArray(raw)) {
                return raw.filter((entry): entry is number => typeof entry === 'number');
            }
            if (typeof raw === 'number') {
                return [raw];
            }
        }
        return [];
    };
    const reactants = pickIds('reactants', 'reactantIds', 'reactantId', 'reactant', 'reactantsId');
    const products = pickIds('products', 'productIds', 'productId', 'product', 'productsId');
    return { reactants, products };
}

/** Volume/species id sets for reference checks. */
function idSets(state: FestimState): { volumeIds: Set<number>; surfaceIds: Set<number>; speciesIds: Set<number> } {
    const volumeIds = new Set<number>();
    const surfaceIds = new Set<number>();
    if (Array.isArray(state.subdomains)) {
        for (const entry of state.subdomains) {
            if (Number.isInteger(entry.id)) {
                if (entry.kind === 'volume') {
                    volumeIds.add(entry.id);
                } else if (entry.kind === 'surface') {
                    surfaceIds.add(entry.id);
                }
            }
        }
    }
    const speciesIds = new Set<number>();
    if (Array.isArray(state.species)) {
        for (const entry of state.species) {
            if (Number.isInteger(entry.id)) {
                speciesIds.add(entry.id);
            }
        }
    }
    if (Array.isArray(state.implicitSpecies)) {
        for (const entry of state.implicitSpecies) {
            if (Number.isInteger(entry.id)) {
                speciesIds.add(entry.id);
            }
        }
    }
    return { volumeIds, surfaceIds, speciesIds };
}

/** Validate one generic callable value (number or callable descriptor). */
function validateGenericValue(
    value: unknown,
    path: string,
    category: FestimValidationIssue['category'],
    allowedArgs: string[],
    code: string,
    issues: FestimValidationIssue[]
): void {
    if (value === undefined) {
        return;
    }
    if (typeof value === 'string') {
        if (value.trim().length === 0) {
            issues.push({
                severity: 'error',
                category,
                code,
                message: `${path} has an empty expression.`,
                path,
                suggestion: 'Provide a non-empty expression.'
            });
        }
        return;
    }
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) {
            issues.push({
                severity: 'error',
                category,
                code,
                message: `${path} has a non-finite constant value.`,
                path,
                suggestion: 'Use a finite constant value.'
            });
        }
        return;
    }
    if (!isCallableValue(value) && !isTCallableValue(value)) {
        issues.push({
            severity: 'error',
            category,
            code,
            message: `${path} has an unsupported value.`,
            path,
            suggestion: 'Use a constant or a callable value.'
        });
        return;
    }
    if (!callableExprOk(value)) {
        issues.push({
            severity: 'error',
            category,
            code,
            message: `${path} has an empty callable expression.`,
            path,
            suggestion: 'Provide a non-empty callable expression.'
        });
        return;
    }
    if (!argsWithin(value, allowedArgs)) {
        issues.push({
            severity: 'error',
            category,
            code,
            message: `${path} uses unsupported callable arguments.`,
            path,
            suggestion: `Use only ${allowedArgs.join(', ')} arguments.`
        });
    }
}

/** Whether a live gas-species pressure reference resolves to a defined gas species. */
function isKnownGasSpeciesRef(state: FestimState | undefined, value: unknown): boolean {
    if (state === undefined || !isGasSpeciesPressure(value)) {
        return false;
    }
    const record = value as FestimGasSpeciesPressure;
    const byId = record.speciesId;
    const byName = record.name;
    if (typeof byId === 'number' && Number.isInteger(byId)) {
        if (Array.isArray(state.gasSpecies) && state.gasSpecies.some((entry) => entry.id === byId)) {
            return true;
        }
        const inline = (state.enclosures ?? []).some((entry) => (entry.species ?? []).some((species) => species.id === byId));
        if (inline) {
            return true;
        }
    }
    if (typeof byName === 'string' && byName.trim().length > 0) {
        if (Array.isArray(state.gasSpecies) && state.gasSpecies.some((entry) => entry.name === byName)) {
            return true;
        }
        return (state.enclosures ?? []).some((entry) => (entry.species ?? []).some((species) => species.name === byName));
    }
    return false;
}

/** Validate one pressure value (constant, `{x, t, T}` callable, or a live gas-species pressure). */
function validatePressureValue(
    value: unknown,
    path: string,
    category: FestimValidationIssue['category'],
    enforceWeakly: boolean | undefined,
    penalty: number | undefined,
    issues: FestimValidationIssue[],
    state?: FestimState
): void {
    if (value === undefined) {
        return;
    }
    if (typeof value === 'number') {
        if (!Number.isFinite(value) || value < 0) {
            issues.push({
                severity: 'error',
                category,
                code: 'invalid-pressure',
                message: `${path} has an invalid pressure.`,
                path,
                suggestion: 'Use a non-negative pressure in Pa.'
            });
        }
        return;
    }
    if (isGasSpeciesPressure(value)) {
        if (state !== undefined && !isKnownGasSpeciesRef(state, value)) {
            issues.push({
                severity: 'error',
                category,
                code: 'unknown-gas-species',
                message: `${path} is coupled to a gas species that does not belong to any enclosure of the model.`,
                path,
                suggestion: 'Define the gas species in an enclosure and reference it by id or name.'
            });
        }
        if (enforceWeakly !== true || penalty === undefined || !isFiniteNumber(penalty) || penalty <= 0) {
            issues.push({
                severity: 'error',
                category,
                code: 'missing-penalty',
                message: `${path} can only be enforced weakly: pass enforce_weakly=True and a penalty (a dimensionless value of order 10-100).`,
                path: enforceWeakly !== true ? path : `${path}.penalty`,
                suggestion: 'Enforce weakly with a dimensionless penalty around 10-100.'
            });
        }
        return;
    }
    if (isTCallableValue(value) || isCallableValue(value)) {
        if (!callableExprOk(value) || !isSupportedPressureCallable(value)) {
            issues.push({
                severity: 'error',
                category,
                code: 'unsupported-pressure-callable',
                message: `${path}: pressure function not supported.`,
                path,
                suggestion: 'Use a callable over a subset of {x, t, T}.'
            });
        }
        return;
    }
    issues.push({
        severity: 'error',
        category,
        code: 'unsupported-pressure-callable',
        message: `${path}: pressure function not supported.`,
        path,
        suggestion: 'Use a constant or a callable over a subset of {x, t, T}.'
    });
}

/** Whether a 1D vertex list is strictly increasing with at least two finite points. */
function isValidVertexList(vertices: unknown): vertices is number[] {
    if (!Array.isArray(vertices) || vertices.length < 2) {
        return false;
    }
    for (let index = 0; index < vertices.length; index++) {
        if (!isFiniteNumber(vertices[index])) {
            return false;
        }
        if (index > 0 && !(vertices[index] > vertices[index - 1])) {
            return false;
        }
    }
    return true;
}

/** Approximate numeric equality for border tiling (absolute tolerance 1e-12). */
function numbersClose(a: number, b: number): boolean {
    return Math.abs(a - b) <= 1e-12;
}

/** Check that names are unique within a collection (material and species namespaces). */
function checkDuplicateNames(
    entries: Array<{ id?: number; name?: string }>,
    path: string,
    category: FestimValidationIssue['category'],
    issues: FestimValidationIssue[]
): void {
    const seen = new Set<string>();
    for (const entry of entries) {
        const name = typeof entry.name === 'string' ? entry.name.trim() : '';
        if (name.length === 0) {
            continue;
        }
        if (seen.has(name)) {
            issues.push({
                severity: 'error',
                category,
                code: 'duplicate-name',
                message: `Duplicate name '${name}' in ${path}.`,
                path: entry.id !== undefined ? `${path}.${entry.id}` : path,
                suggestion: 'Make names unique within the collection.'
            });
        } else {
            seen.add(name);
        }
    }
}

/** Coordinate-system check shared by every mesh kind (`check_mesh_dim_coords` plus radius sanity). */
function checkCoordinateSystem(mesh: FestimMesh, meshPath: string, issues: FestimValidationIssue[], vertices: number[] | undefined): void {
    if (mesh.coordinateSystem !== undefined) {
        if (mesh.coordinateSystem !== 'cartesian' && mesh.coordinateSystem !== 'cylindrical' && mesh.coordinateSystem !== 'spherical') {
            issues.push({
                severity: 'error',
                category: 'mesh',
                code: 'invalid-coordinate-system',
                message: `Mesh ${meshPath} has an unsupported coordinate system '${mesh.coordinateSystem}'.`,
                path: `${meshPath}.coordinateSystem`,
                suggestion: 'Use cartesian, cylindrical, or spherical.'
            });
            return;
        }
    }
    if (mesh.meshDimension !== undefined) {
        if (!Number.isInteger(mesh.meshDimension) || (mesh.meshDimension !== 1 && mesh.meshDimension !== 2 && mesh.meshDimension !== 3)) {
            issues.push({
                severity: 'error',
                category: 'mesh',
                code: 'invalid-mesh-dimension',
                message: `Mesh ${meshPath} has an invalid mesh dimension '${mesh.meshDimension}'.`,
                path: `${meshPath}.meshDimension`,
                suggestion: 'Use 1, 2, or 3.'
            });
            return;
        }
        if (mesh.coordinateSystem === 'spherical' && mesh.meshDimension !== 1) {
            issues.push({
                severity: 'error',
                category: 'mesh',
                code: 'invalid-coordinate-system',
                message: `Mesh ${meshPath} uses spherical coordinates in ${mesh.meshDimension}D; spherical coordinates can be used for one-dimensional domains only.`,
                path: `${meshPath}.coordinateSystem`,
                suggestion: 'Use a 1D mesh for spherical coordinates.'
            });
        }
        if (mesh.coordinateSystem === 'cylindrical' && mesh.meshDimension === 3) {
            issues.push({
                severity: 'error',
                category: 'mesh',
                code: 'invalid-coordinate-system',
                message: `Mesh ${meshPath} uses cylindrical coordinates in 3D; cylindrical coordinates cannot be used for 3D domains.`,
                path: `${meshPath}.coordinateSystem`,
                suggestion: 'Use a 1D or 2D mesh for cylindrical coordinates.'
            });
        }
    }
    if (vertices !== undefined && (mesh.coordinateSystem === 'cylindrical' || mesh.coordinateSystem === 'spherical') && vertices[0] < 0) {
        issues.push({
            severity: 'error',
            category: 'mesh',
            code: 'invalid-radius',
            message: `Mesh ${meshPath} uses a radial coordinate system with a negative radius.`,
            path: `${meshPath}.vertices`,
            suggestion: 'Use non-negative radial vertices for cylindrical or spherical systems.'
        });
    }
}

/** Validate one mesh definition (1D authoring, XDMF ingestion, or an external DOLFINx mesh). */
function validateMeshEntries(state: FestimState, issues: FestimValidationIssue[]): void {
    if (!Array.isArray(state.mesh)) {
        return;
    }
    for (const mesh of state.mesh) {
        const meshPath = `mesh.${mesh.id ?? '?'}`;
        if (mesh.kind !== 'mesh1d' && mesh.kind !== 'xdmf' && mesh.kind !== 'dolfinx') {
            issues.push({
                severity: 'error',
                category: 'mesh',
                code: 'unsupported-mesh-kind',
                message: `Mesh ${meshPath} uses kind '${mesh.kind}'; supported kinds are mesh1d, xdmf, and dolfinx.`,
                path: meshPath,
                suggestion: 'Use Mesh1D vertices, MeshFromXDMF files, or an external DOLFINx mesh.'
            });
            continue;
        }
        if (mesh.kind === 'xdmf') {
            if (typeof mesh.volumeFile !== 'string' || mesh.volumeFile.trim().length === 0) {
                issues.push({
                    severity: 'error',
                    category: 'mesh',
                    code: 'missing-xdmf-file',
                    message: `Mesh ${meshPath} is missing a volume file.`,
                    path: `${meshPath}.volumeFile`,
                    suggestion: 'Pick the XDMF volume file written by the CAD mesher.'
                });
            }
            if (typeof mesh.facetFile !== 'string' || mesh.facetFile.trim().length === 0) {
                issues.push({
                    severity: 'error',
                    category: 'mesh',
                    code: 'missing-xdmf-file',
                    message: `Mesh ${meshPath} is missing a facet file.`,
                    path: `${meshPath}.facetFile`,
                    suggestion: 'Pick the XDMF facet file written by the CAD mesher.'
                });
            }
            checkCoordinateSystem(mesh, meshPath, issues, undefined);
            continue;
        }
        if (mesh.kind === 'dolfinx') {
            checkCoordinateSystem(mesh, meshPath, issues, undefined);
            if (typeof mesh.dolfinxMesh !== 'string' || mesh.dolfinxMesh.trim().length === 0) {
                issues.push({
                    severity: 'warning',
                    category: 'mesh',
                    code: 'missing-dolfinx-mesh',
                    message: `Mesh ${meshPath} has no DOLFINx mesh variable; generated code leaves the mesh to be built outside the schema.`,
                    path: `${meshPath}.dolfinxMesh`,
                    suggestion: 'Name the external dolfinx.mesh.Mesh variable used by F.Mesh.'
                });
            }
            continue;
        }
        checkCoordinateSystem(mesh, meshPath, issues, mesh.vertices);
        if (mesh.gradedRefinement !== undefined) {
            const refinementType = (mesh.gradedRefinement as FestimMeshGradedRefinement | undefined)?.type;
            if (refinementType !== 'uniform' && refinementType !== 'linear') {
                issues.push({
                    severity: 'error',
                    category: 'mesh',
                    code: 'invalid-graded-refinement',
                    message: `Mesh ${meshPath} has an unsupported graded-refinement type.`,
                    path: `${meshPath}.gradedRefinement`,
                    suggestion: 'Use uniform or linear.'
                });
            }
        }
        const hasVertices = mesh.vertices !== undefined;
        const hasBlocks = mesh.blocks !== undefined;
        if (hasVertices && hasBlocks) {
            issues.push({
                severity: 'error',
                category: 'mesh',
                code: 'ambiguous-mesh',
                message: `Mesh ${meshPath} defines both vertices and blocks.`,
                path: meshPath,
                suggestion: 'Use vertices for a single block or blocks for disconnected blocks.'
            });
            continue;
        }
        if (!hasVertices && !hasBlocks) {
            issues.push({
                severity: 'error',
                category: 'mesh',
                code: 'missing-vertices',
                message: `Mesh ${meshPath} has no vertices.`,
                path: meshPath,
                suggestion: 'Provide at least two sorted vertices.'
            });
            continue;
        }
        if (hasVertices) {
            if (!isValidVertexList(mesh.vertices)) {
                issues.push({
                    severity: 'error',
                    category: 'mesh',
                    code: 'invalid-vertices',
                    message: `Mesh ${meshPath} vertices must be at least two finite, strictly increasing numbers.`,
                    path: `${meshPath}.vertices`,
                    suggestion: 'Sort the vertices in increasing order with at least two points.'
                });
            }
        }
        if (hasBlocks) {
            const blocks = mesh.blocks as number[][];
            if (!Array.isArray(blocks) || blocks.length === 0) {
                issues.push({
                    severity: 'error',
                    category: 'mesh',
                    code: 'invalid-vertices',
                    message: `Mesh ${meshPath} blocks must be a non-empty list of vertex blocks.`,
                    path: `${meshPath}.blocks`,
                    suggestion: 'Provide at least one vertex block.'
                });
            } else {
                for (const block of blocks) {
                    if (!isValidVertexList(block)) {
                        issues.push({
                            severity: 'error',
                            category: 'mesh',
                            code: 'invalid-vertices',
                            message: `Mesh ${meshPath} has a block with fewer than two finite, strictly increasing vertices.`,
                            path: `${meshPath}.blocks`,
                            suggestion: 'Sort each block with at least two points.'
                        });
                    }
                }
                const validBlocks = blocks.filter((block) => isValidVertexList(block));
                const ordered = [...validBlocks].sort((a, b) => a[0] - b[0]);
                for (let index = 1; index < ordered.length; index++) {
                    if (ordered[index][0] < ordered[index - 1][ordered[index - 1].length - 1]) {
                        issues.push({
                            severity: 'error',
                            category: 'mesh',
                            code: 'blocks-overlap',
                            message: `Mesh ${meshPath} disconnected blocks overlap.`,
                            path: `${meshPath}.blocks`,
                            suggestion: 'Order disconnected blocks so they do not overlap.'
                        });
                        break;
                    }
                }
                if (ordered.length > 1) {
                    issues.push({
                        severity: 'warning',
                        category: 'mesh',
                        code: 'disconnected-blocks-uncoupled',
                        message: `Mesh ${meshPath} uses ${ordered.length} disconnected blocks; gaps have no direct diffusion coupling (an enclosure with surface reactions can couple them through the gas phase).`,
                        path: `${meshPath}.blocks`,
                        suggestion: 'Keep gaps uncoupled, or remove a block until enclosures are supported.'
                    });
                }
            }
        }
    }
}

/**
 * Normalized problem family read from raw state. Accepts the schema spellings
 * and the upstream class-name spellings (`HydrogenTransportProblemDiscontinuous`,
 * `…ChangeVar`) so hand-written and generated projects resolve alike.
 */
function readProblemKind(state: FestimState): string {
    const raw = (state as unknown as Record<string, unknown>)['problemKind'];
    if (raw === undefined || raw === null) {
        return 'continuous';
    }
    if (typeof raw !== 'string') {
        return String(raw);
    }
    const compact = raw.trim().toLowerCase().replace(/[-_]/g, '');
    if (compact.includes('changevar')) {
        return 'changevar';
    }
    if (compact.includes('discontinuous')) {
        return 'discontinuous';
    }
    if (compact.includes('continuous')) {
        return 'continuous';
    }
    return raw.trim();
}

/** Mesh topological dimension used by codimension rules (undefined when the state cannot tell). */
function meshDimensionForValidation(state: FestimState): number | undefined {
    const mesh = Array.isArray(state.mesh) && state.mesh[0] !== undefined ? state.mesh[0] : undefined;
    if (mesh === undefined) {
        return undefined;
    }
    if (mesh.meshDimension !== undefined && Number.isInteger(mesh.meshDimension) && mesh.meshDimension >= 1 && mesh.meshDimension <= 3) {
        return mesh.meshDimension;
    }
    if (mesh.kind === 'mesh1d' || (Array.isArray(mesh.blocks) && mesh.blocks.length > 0)) {
        return 1;
    }
    return undefined;
}

/**
 * Validate one species-subdomain restriction list for the active problem
 * family. The discontinuous family requires a non-empty list of unique volume
 * ids; the continuous family refuses an authored restriction.
 */
function validateSpeciesSubdomainRestriction(
    entry: { id?: number; name?: string; subdomains?: unknown },
    path: string,
    category: FestimValidationIssue['category'],
    codePrefix: string,
    problemKind: string,
    volumeIds: Set<number>,
    issues: FestimValidationIssue[]
): void {
    const raw = entry.subdomains;
    const label = typeof entry.name === 'string' && entry.name.trim().length > 0 ? entry.name : path;
    if (problemKind !== 'discontinuous') {
        if (Array.isArray(raw) && raw.length > 0) {
            issues.push({
                severity: 'error',
                category,
                code: `${codePrefix}.subdomains-require-discontinuous`,
                message: `${label} restricts subdomains; only the discontinuous problem family supports per-subdomain species.`,
                path: `${path}.subdomains`,
                suggestion: 'Select the discontinuous problem family, or remove the subdomain restriction.'
            });
        }
        return;
    }
    if (raw === undefined) {
        issues.push({
            severity: 'error',
            category,
            code: `${codePrefix}.subdomains-required`,
            message: `${label} must list its volume subdomains in a discontinuous problem.`,
            path,
            suggestion: 'Give the species a non-empty list of volume subdomain ids (Use all volumes fills it).'
        });
        return;
    }
    if (!Array.isArray(raw)) {
        issues.push({
            severity: 'error',
            category,
            code: `${codePrefix}.subdomains-type`,
            message: `${label} subdomains must be a list of volume subdomain ids.`,
            path: `${path}.subdomains`,
            suggestion: 'Give subdomains as a list of volume subdomain ids.'
        });
        return;
    }
    if (raw.length === 0) {
        issues.push({
            severity: 'error',
            category,
            code: `${codePrefix}.subdomains-required`,
            message: `${label} must list at least one volume subdomain in a discontinuous problem.`,
            path: `${path}.subdomains`,
            suggestion: 'Select at least one volume subdomain (Use all volumes fills the list).'
        });
        return;
    }
    const seen = new Set<number>();
    for (const value of raw as unknown[]) {
        if (!Number.isInteger(value) || (value as number) === 0) {
            issues.push({
                severity: 'error',
                category,
                code: `${codePrefix}.subdomains-type`,
                message: `${label} has an invalid subdomain id '${String(value)}'.`,
                path: `${path}.subdomains`,
                suggestion: 'Use non-zero integer volume subdomain ids.'
            });
            continue;
        }
        const id = value as number;
        if (seen.has(id)) {
            issues.push({
                severity: 'error',
                category,
                code: `${codePrefix}.subdomains-duplicate`,
                message: `${label} lists volume subdomain ${id} more than once.`,
                path: `${path}.subdomains`,
                suggestion: 'Keep each volume subdomain id once.'
            });
        } else {
            seen.add(id);
        }
        if (!volumeIds.has(id)) {
            issues.push({
                severity: 'error',
                category,
                code: `${codePrefix}.subdomains-unknown`,
                message: `${label} references unknown volume subdomain ${id}.`,
                path: `${path}.subdomains`,
                suggestion: 'Pick defined volume subdomain ids.'
            });
        }
    }
}

/**
 * Validate the problem-family contract: change-of-variable refusal, the
 * discontinuous family gate for enclosures/interfaces/manifolds, and species
 * subdomain restrictions. Mirrors `_check_problem_selection` in the Python
 * service with the same finding codes.
 */
function validateProblemSelection(state: FestimState, issues: FestimValidationIssue[]): void {
    const problemKind = readProblemKind(state);
    if (problemKind === 'changevar') {
        issues.push({
            severity: 'error',
            category: 'general',
            code: 'problem.changevar-refused',
            message:
                'HydrogenTransportProblemDiscontinuousChangeVar is not supported; it solves in the change-of-variable theta and is deprecated upstream.',
            path: 'problemKind',
            suggestion: 'Use HydrogenTransportProblemDiscontinuous (solving in concentration) for discontinuous problems.'
        });
        return;
    }
    const hasEnclosures = Array.isArray(state.enclosures) && state.enclosures.length > 0;
    const hasInterfaces = Array.isArray(state.interfaces) && state.interfaces.length > 0;
    const hasManifolds = Array.isArray(state.subdomains) && state.subdomains.some((entry) => entry.dim !== undefined);
    if (problemKind !== 'discontinuous') {
        if (hasEnclosures) {
            issues.push({
                severity: 'error',
                category: 'enclosures',
                code: 'enclosures.requires-discontinuous',
                message:
                    'Gas enclosures are not supported by HydrogenTransportProblem. Use festim.HydrogenTransportProblemDiscontinuous instead, which solves a blocked system the enclosure pressures can be added to.',
                path: 'enclosures',
                suggestion: 'Switch the problem family to discontinuous to host enclosures.'
            });
        }
        if (hasInterfaces) {
            issues.push({
                severity: 'error',
                category: 'interfaces',
                code: 'interfaces.requires-discontinuous',
                message:
                    'Interfaces are not supported by HydrogenTransportProblem. Use festim.HydrogenTransportProblemDiscontinuous instead, which solves per-subdomain spaces with species subdomain restriction.',
                path: 'interfaces',
                suggestion: 'Switch the problem family to discontinuous to couple interfaces.'
            });
        }
        if (hasManifolds) {
            issues.push({
                severity: 'error',
                category: 'subdomains',
                code: 'subdomains.manifold-requires-discontinuous',
                message:
                    'Codimensional manifolds are not supported by HydrogenTransportProblem. Use festim.HydrogenTransportProblemDiscontinuous instead, which solves mixed-dimensional assembly with per-subdomain spaces.',
                path: 'subdomains',
                suggestion: 'Switch the problem family to discontinuous to author manifolds.'
            });
        }
    }
    const volumeIds = idSets(state).volumeIds;
    if (Array.isArray(state.species)) {
        for (const species of state.species) {
            validateSpeciesSubdomainRestriction(
                species,
                `species.${species.id ?? '?'}`,
                'species',
                'species',
                problemKind,
                volumeIds,
                issues
            );
        }
    }
    if (Array.isArray(state.implicitSpecies)) {
        for (const entry of state.implicitSpecies) {
            validateSpeciesSubdomainRestriction(
                entry,
                `implicitSpecies.${entry.id ?? '?'}`,
                'implicitSpecies',
                'implicitSpecies',
                problemKind,
                volumeIds,
                issues
            );
        }
    }
}

/** Validate one solver tolerance value (positive constant or `t`-only callable). */
function validateToleranceValue(value: unknown, path: string, code: string, issues: FestimValidationIssue[]): void {
    if (isFiniteNumber(value)) {
        if (value <= 0) {
            issues.push({
                severity: 'error',
                category: 'settings',
                code,
                message: `${path} must be positive.`,
                path,
                suggestion: 'Use a positive tolerance (atol 1e10 and rtol 1e-10 are common starting points).'
            });
        }
        return;
    }
    if (isTCallableValue(value)) {
        if (!callableExprOk(value)) {
            issues.push({
                severity: 'error',
                category: 'settings',
                code,
                message: `${path} has an empty callable expression.`,
                path,
                suggestion: 'Enter a t-only expression such as `1e10 if t < 100 else 1e8`.'
            });
        } else if (!isTimeOnlyFestimExpression((value as FestimTCallableValue).expr)) {
            issues.push({
                severity: 'error',
                category: 'settings',
                code,
                message: `${path} must be a function of t only; x and T are not allowed.`,
                path,
                suggestion: 'Use a t-only expression; spatial forms stay outside the tolerance vocabulary.'
            });
        }
        return;
    }
    issues.push({
        severity: 'error',
        category: 'settings',
        code,
        message: `${path} must be a positive number or a time-only callable.`,
        path,
        suggestion: 'Use a constant tolerance or a `{ kind: tCallable, expr }` descriptor.'
    });
}

/** Validate one authored stepsize controller against the FESTIM constructor rules. */
function validateStepsize(stepsize: FestimStepsize, issues: FestimValidationIssue[]): void {
    const stepsizePath = 'settings.stepsize';
    if (stepsize.growthFactor !== undefined) {
        if (!isFiniteNumber(stepsize.growthFactor) || stepsize.growthFactor <= 1) {
            issues.push({
                severity: 'error',
                category: 'settings',
                code: 'invalid-stepsize-growth',
                message: 'stepsize.growthFactor must be a finite number > 1.',
                path: `${stepsizePath}.growthFactor`,
                suggestion: 'Use a growth factor above 1 (for example 1.2).'
            });
        }
    }
    if (stepsize.cutbackFactor !== undefined) {
        if (!isFiniteNumber(stepsize.cutbackFactor) || stepsize.cutbackFactor <= 0 || stepsize.cutbackFactor >= 1) {
            issues.push({
                severity: 'error',
                category: 'settings',
                code: 'invalid-stepsize-cutback',
                message: 'stepsize.cutbackFactor must satisfy 0 < value < 1.',
                path: `${stepsizePath}.cutbackFactor`,
                suggestion: 'Use a cutback factor between 0 and 1 (for example 0.5).'
            });
        }
    }
    if (stepsize.targetNbIterations !== undefined) {
        if (!Number.isInteger(stepsize.targetNbIterations) || stepsize.targetNbIterations < 1) {
            issues.push({
                severity: 'error',
                category: 'settings',
                code: 'invalid-stepsize-target',
                message: 'stepsize.targetNbIterations must be an integer >= 1.',
                path: `${stepsizePath}.targetNbIterations`,
                suggestion: 'Use a positive Newton-iteration target (for example 4).'
            });
        }
    }
    if (stepsize.maxStepsize !== undefined) {
        if (isFiniteNumber(stepsize.maxStepsize)) {
            if (stepsize.maxStepsize <= 0) {
                issues.push({
                    severity: 'error',
                    category: 'settings',
                    code: 'invalid-stepsize-max',
                    message: 'stepsize.maxStepsize must be positive.',
                    path: `${stepsizePath}.maxStepsize`,
                    suggestion: 'Use a positive maximum timestep.'
                });
            } else if (isFiniteNumber(stepsize.initialValue) && stepsize.maxStepsize < stepsize.initialValue) {
                issues.push({
                    severity: 'error',
                    category: 'settings',
                    code: 'stepsize.max-below-initial',
                    message: 'stepsize.maxStepsize cannot be smaller than stepsize.initialValue.',
                    path: `${stepsizePath}.maxStepsize`,
                    suggestion: 'Raise the maximum timestep or lower the initial timestep.'
                });
            }
        } else if (isTCallableValue(stepsize.maxStepsize)) {
            if (!callableExprOk(stepsize.maxStepsize)) {
                issues.push({
                    severity: 'error',
                    category: 'settings',
                    code: 'invalid-stepsize-max',
                    message: 'stepsize.maxStepsize has an empty callable expression.',
                    path: `${stepsizePath}.maxStepsize`,
                    suggestion: 'Enter a t-only expression such as `1.0 if t < 10 else 10.0`.'
                });
            } else if (!isTimeOnlyFestimExpression((stepsize.maxStepsize as FestimTCallableValue).expr)) {
                issues.push({
                    severity: 'error',
                    category: 'settings',
                    code: 'invalid-stepsize-max',
                    message: 'stepsize.maxStepsize must be a function of t only; x and T are not allowed.',
                    path: `${stepsizePath}.maxStepsize`,
                    suggestion: 'Use a t-only expression; FESTIM calls the maximum-stepsize callable with time.'
                });
            }
        } else {
            issues.push({
                severity: 'error',
                category: 'settings',
                code: 'invalid-stepsize-max',
                message: 'stepsize.maxStepsize must be a positive number or a time-only callable.',
                path: `${stepsizePath}.maxStepsize`,
                suggestion: 'Use a constant maximum timestep or a `{ kind: tCallable, expr }` descriptor.'
            });
        }
    }
    if (stepsize.milestones !== undefined) {
        if (!Array.isArray(stepsize.milestones)) {
            issues.push({
                severity: 'error',
                category: 'settings',
                code: 'invalid-stepsize-milestones',
                message: 'stepsize.milestones must be a list of positive times.',
                path: `${stepsizePath}.milestones`,
                suggestion: 'Give positive milestone times in seconds.'
            });
        } else {
            const values: number[] = [];
            for (const value of stepsize.milestones) {
                if (!isFiniteNumber(value) || value <= 0) {
                    issues.push({
                        severity: 'error',
                        category: 'settings',
                        code: 'invalid-stepsize-milestones',
                        message: 'Every stepsize milestone must be a finite positive time.',
                        path: `${stepsizePath}.milestones`,
                        suggestion: 'Remove non-positive milestones; times are in seconds.'
                    });
                    continue;
                }
                values.push(value);
            }
            const sorted = [...values].sort((a, b) => a - b);
            for (let index = 1; index < sorted.length; index += 1) {
                if (sorted[index] === sorted[index - 1]) {
                    issues.push({
                        severity: 'warning',
                        category: 'settings',
                        code: 'stepsize.milestone-duplicate',
                        message: `Milestone ${sorted[index]} is listed more than once.`,
                        path: `${stepsizePath}.milestones`,
                        suggestion: 'Keep each milestone time once; the generator emits a sorted, unique list.'
                    });
                } else if (sorted[index] - sorted[index - 1] <= 1e-5 * Math.max(Math.abs(sorted[index]), Math.abs(sorted[index - 1]), 1)) {
                    issues.push({
                        severity: 'warning',
                        category: 'settings',
                        code: 'stepsize.milestone-overlap',
                        message: `Milestones ${sorted[index - 1]} and ${sorted[index]} are within the 1e-5 matching tolerance.`,
                        path: `${stepsizePath}.milestones`,
                        suggestion: 'Space milestones apart, or tighten the milestone tolerance if the solver must distinguish them.'
                    });
                }
            }
            if (values.length > 0 && !supportsFestimMilestones(stepsize)) {
                issues.push({
                    severity: 'error',
                    category: 'settings',
                    code: 'stepsize.milestones-not-adaptive',
                    message: 'Milestones require adaptive stepsize: set both growthFactor and cutbackFactor.',
                    path: `${stepsizePath}.milestones`,
                    suggestion: 'Set growthFactor > 1 and 0 < cutbackFactor < 1, or remove the milestones.'
                });
            }
        }
    }
    if (isAdaptiveFestimStepsize(stepsize) && !supportsFestimMilestones(stepsize)) {
        issues.push({
            severity: 'warning',
            category: 'settings',
            code: 'stepsize.partial-adaptive',
            message: 'Adaptive stepsize needs both growthFactor and cutbackFactor; FESTIM cannot adapt with only one input.',
            path: stepsizePath,
            suggestion: 'Set both factors (and optionally targetNbIterations) for a complete adaptive controller.'
        });
    }
}

/** Validate one project run configuration (orchestration metadata, not solver settings). */
function validateRunConfig(run: unknown, issues: FestimValidationIssue[]): void {
    if (typeof run !== 'object' || run === null || Array.isArray(run)) {
        issues.push({
            severity: 'error',
            category: 'run',
            code: 'invalid-run-config',
            message: 'run must be an object with an optional process count and host list.',
            path: 'run',
            suggestion: 'Use `{ "processes": 1 }` or remove the section.'
        });
        return;
    }
    const record = run as Record<string, unknown>;
    const processes = record['processes'];
    if (processes !== undefined) {
        if (typeof processes !== 'number' || !Number.isInteger(processes) || processes < 1 || processes > FESTIM_MAX_MPI_PROCESSES) {
            issues.push({
                severity: 'error',
                category: 'run',
                code: 'invalid-run-processes',
                message: `run.processes must be an integer between 1 and ${FESTIM_MAX_MPI_PROCESSES}.`,
                path: 'run.processes',
                suggestion: 'Use 1 for a plain Python launch or a local MPI rank count up to 128.'
            });
        }
    }
    const hosts = record['hosts'];
    if (hosts !== undefined) {
        if (!Array.isArray(hosts)) {
            issues.push({
                severity: 'error',
                category: 'run',
                code: 'invalid-run-hosts',
                message: 'run.hosts must be a list of host names.',
                path: 'run.hosts',
                suggestion: 'Use a list of trimmed, unique host names.'
            });
        } else {
            const seen = new Set<string>();
            for (const host of hosts) {
                if (typeof host !== 'string' || host.trim().length === 0 || host !== host.trim()) {
                    issues.push({
                        severity: 'error',
                        category: 'run',
                        code: 'invalid-run-hosts',
                        message: 'Every run host must be a non-empty, trimmed host name.',
                        path: 'run.hosts',
                        suggestion: 'Remove empty entries and surrounding whitespace.'
                    });
                    continue;
                }
                if (seen.has(host)) {
                    issues.push({
                        severity: 'error',
                        category: 'run',
                        code: 'invalid-run-hosts',
                        message: `Host '${host}' is listed more than once.`,
                        path: 'run.hosts',
                        suggestion: 'Keep each MPI host once.'
                    });
                } else {
                    seen.add(host);
                }
            }
        }
    }
}

/** Whether an optional string field is a non-empty string when present. */
function optionalNonEmptyString(value: unknown): boolean {
    return value === undefined || (typeof value === 'string' && value.trim().length > 0);
}

/** Validate one recorded export summary row (finite values, positive ids, basename filenames). */
function validateRunHistoryRow(row: unknown, path: string, issues: FestimValidationIssue[]): void {
    if (typeof row !== 'object' || row === null || Array.isArray(row)) {
        issues.push({
            severity: 'error',
            category: 'run',
            code: 'invalid-run-history-row',
            message: `${path} must be an export summary row.`,
            path,
            suggestion: 'Record the row from a successful run export summary.'
        });
        return;
    }
    const record = row as Record<string, unknown>;
    const exportId = record['exportId'];
    if (typeof exportId !== 'number' || !Number.isInteger(exportId) || exportId < 1) {
        issues.push({
            severity: 'error',
            category: 'run',
            code: 'invalid-run-history-export-id',
            message: `${path}.exportId must be a positive integer.`,
            path: `${path}.exportId`,
            suggestion: 'Use the positive id of the authored export.'
        });
    }
    if (typeof record['kind'] !== 'string' || (record['kind'] as string).trim().length === 0) {
        issues.push({
            severity: 'error',
            category: 'run',
            code: 'invalid-run-history-kind',
            message: `${path}.kind must be a non-empty export kind.`,
            path: `${path}.kind`,
            suggestion: 'Use the authored export kind (for example SurfaceFlux).'
        });
    }
    if (typeof record['label'] !== 'string' || (record['label'] as string).trim().length === 0) {
        issues.push({
            severity: 'error',
            category: 'run',
            code: 'invalid-run-history-label',
            message: `${path}.label must be a non-empty row label.`,
            path: `${path}.label`,
            suggestion: 'Use the export name or the kind label recorded with the summary.'
        });
    }
    for (const key of ['unit', 'target'] as const) {
        if (!optionalNonEmptyString(record[key])) {
            issues.push({
                severity: 'error',
                category: 'run',
                code: 'invalid-run-history-row',
                message: `${path}.${key} must be a non-empty string when set.`,
                path: `${path}.${key}`,
                suggestion: 'Remove the field or provide its display text.'
            });
        }
    }
    const filename = record['filename'];
    if (filename !== undefined) {
        if (typeof filename !== 'string' || filename.trim().length === 0) {
            issues.push({
                severity: 'error',
                category: 'run',
                code: 'invalid-run-history-row',
                message: `${path}.filename must be a non-empty basename when set.`,
                path: `${path}.filename`,
                suggestion: 'Store only the CSV basename; run history never keeps artifact paths.'
            });
        } else if (/[\\/]/.test(filename) || /^[a-zA-Z]:/.test(filename)) {
            issues.push({
                severity: 'error',
                category: 'run',
                code: 'run-history-path-not-allowed',
                message: `${path}.filename stores a path instead of a basename.`,
                path: `${path}.filename`,
                suggestion: 'Keep only the file name so the project survives moving the run directory.'
            });
        }
    }
    for (const key of ['latest', 'min', 'max'] as const) {
        const value = record[key];
        if (value !== undefined && !isFiniteNumber(value)) {
            issues.push({
                severity: 'error',
                category: 'run',
                code: 'invalid-run-history-value',
                message: `${path}.${key} must be a finite number when set.`,
                path: `${path}.${key}`,
                suggestion: 'Record only finite summary values; malformed CSV cells are skipped.'
            });
        }
    }
    const sampleRows = record['rows'];
    if (typeof sampleRows !== 'number' || !Number.isInteger(sampleRows) || sampleRows < 0) {
        issues.push({
            severity: 'error',
            category: 'run',
            code: 'invalid-run-history-rows',
            message: `${path}.rows must be a non-negative integer sample count.`,
            path: `${path}.rows`,
            suggestion: 'Record the number of CSV data rows that carry a finite value.'
        });
    }
}

/** Whether a stored filename is a basename (never a path). */
function isPortableBasename(value: string): boolean {
    return value.trim().length > 0 && !/[\\/]/.test(value) && !/^[a-zA-Z]:/.test(value);
}

/** Validate one derived-series source (identifier, basename, optional export id). */
function validateRunDerivedSource(source: unknown, path: string, issues: FestimValidationIssue[]): void {
    if (typeof source !== 'object' || source === null || Array.isArray(source)) {
        issues.push({
            severity: 'error',
            category: 'run',
            code: 'invalid-run-derived-series-source',
            message: `${path} must be a derived-series source.`,
            path,
            suggestion: 'Record the identifier, CSV basename, and optional export id used by the expression.'
        });
        return;
    }
    const record = source as Record<string, unknown>;
    const name = record['name'];
    if (typeof name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
        issues.push({
            severity: 'error',
            category: 'run',
            code: 'invalid-run-derived-series-source',
            message: `${path}.name must be an expression identifier such as left_flux.`,
            path: `${path}.name`,
            suggestion: 'Use letters, digits, and underscores; start with a letter or underscore.'
        });
    }
    for (const key of ['label', 'column'] as const) {
        if (!optionalNonEmptyString(record[key])) {
            issues.push({
                severity: 'error',
                category: 'run',
                code: 'invalid-run-derived-series-source',
                message: `${path}.${key} must be a non-empty string when set.`,
                path: `${path}.${key}`,
                suggestion: 'Remove the field or provide its display text.'
            });
        }
    }
    const filename = record['filename'];
    if (typeof filename !== 'string' || !isPortableBasename(filename)) {
        issues.push({
            severity: 'error',
            category: 'run',
            code: 'run-history-path-not-allowed',
            message: `${path}.filename must be a CSV basename, not a path.`,
            path: `${path}.filename`,
            suggestion: 'Keep only the file name so the project survives moving the run directory.'
        });
    }
    const exportId = record['exportId'];
    if (exportId !== undefined && (typeof exportId !== 'number' || !Number.isInteger(exportId) || exportId < 1)) {
        issues.push({
            severity: 'error',
            category: 'run',
            code: 'invalid-run-derived-series-source',
            message: `${path}.exportId must be a positive integer when set.`,
            path: `${path}.exportId`,
            suggestion: 'Use the authored export id, or omit the field for a CSV that is not an authored export.'
        });
    }
}

/** Validate one run-level derived series (bounded expression, sources, finite summary). */
function validateRunDerivedSeries(series: unknown, path: string, issues: FestimValidationIssue[]): void {
    if (typeof series !== 'object' || series === null || Array.isArray(series)) {
        issues.push({
            severity: 'error',
            category: 'run',
            code: 'invalid-run-derived-series',
            message: `${path} must be a derived series.`,
            path,
            suggestion: 'Remove the malformed entry or save the series again from Results.'
        });
        return;
    }
    const record = series as Record<string, unknown>;
    const id = record['id'];
    if (typeof id !== 'number' || !Number.isInteger(id) || id < 1) {
        issues.push({
            severity: 'error',
            category: 'run',
            code: 'invalid-run-derived-series-id',
            message: `${path}.id must be a positive integer.`,
            path: `${path}.id`,
            suggestion: 'Use a positive id unique within the recorded run.'
        });
    }
    const name = record['name'];
    if (typeof name !== 'string' || name.trim().length === 0) {
        issues.push({
            severity: 'error',
            category: 'run',
            code: 'invalid-run-derived-series-name',
            message: `${path}.name must be a non-empty display name.`,
            path: `${path}.name`,
            suggestion: 'Name the series after the quantity it represents (for example total desorption flux).'
        });
    }
    const expression = record['expression'];
    if (typeof expression !== 'string' || expression.trim().length === 0 || expression.length > 400) {
        issues.push({
            severity: 'error',
            category: 'run',
            code: 'invalid-run-derived-series-expression',
            message: `${path}.expression must be a non-empty expression of at most 400 characters.`,
            path: `${path}.expression`,
            suggestion: 'Combine source identifiers with +, -, *, /, parentheses, abs, min, or max.'
        });
    }
    if (!optionalNonEmptyString(record['unit'])) {
        issues.push({
            severity: 'error',
            category: 'run',
            code: 'invalid-run-derived-series',
            message: `${path}.unit must be a non-empty string when set.`,
            path: `${path}.unit`,
            suggestion: 'Remove the field or provide its display unit.'
        });
    }
    const sources = record['sources'];
    if (!Array.isArray(sources) || sources.length === 0 || sources.length > 8) {
        issues.push({
            severity: 'error',
            category: 'run',
            code: 'invalid-run-derived-series-source',
            message: `${path}.sources must list between one and eight CSV sources.`,
            path: `${path}.sources`,
            suggestion: 'Save the series from a run that loaded its CSV exports.'
        });
    } else {
        sources.forEach((source, index) => validateRunDerivedSource(source, `${path}.sources.${index}`, issues));
    }
    for (const key of ['latest', 'min', 'max'] as const) {
        const value = record[key];
        if (value !== undefined && !isFiniteNumber(value)) {
            issues.push({
                severity: 'error',
                category: 'run',
                code: 'invalid-run-derived-series-value',
                message: `${path}.${key} must be a finite number when set.`,
                path: `${path}.${key}`,
                suggestion: 'Record only finite evaluated values.'
            });
        }
    }
    const samples = record['samples'];
    if (typeof samples !== 'number' || !Number.isInteger(samples) || samples < 0) {
        issues.push({
            severity: 'error',
            category: 'run',
            code: 'invalid-run-derived-series-samples',
            message: `${path}.samples must be a non-negative integer sample count.`,
            path: `${path}.samples`,
            suggestion: 'Record the number of aligned points the evaluator produced.'
        });
    }
    const alignment = record['alignment'];
    if (alignment !== undefined && alignment !== 'exact' && alignment !== 'interpolated') {
        issues.push({
            severity: 'error',
            category: 'run',
            code: 'invalid-run-derived-series-alignment',
            message: `${path}.alignment must be exact or interpolated when set.`,
            path: `${path}.alignment`,
            suggestion: 'Remove the field or record how the source time grids were aligned.'
        });
    }
}

/** Validate the optional run-level derived series list (unique ids, bounded count). */
function validateRunDerivedSeriesList(value: unknown, path: string, issues: FestimValidationIssue[]): void {
    if (!Array.isArray(value)) {
        issues.push({
            severity: 'error',
            category: 'run',
            code: 'invalid-run-derived-series',
            message: `${path} must be a list of derived series.`,
            path,
            suggestion: 'Remove the section or save the series again from Results.'
        });
        return;
    }
    if (value.length > FESTIM_MAX_RUN_DERIVED_SERIES) {
        issues.push({
            severity: 'error',
            category: 'run',
            code: 'run-derived-series-too-many',
            message: `${path} holds ${value.length} series; at most ${FESTIM_MAX_RUN_DERIVED_SERIES} are kept.`,
            path,
            suggestion: 'Remove a series before saving another.'
        });
    }
    const seen = new Set<number>();
    value.forEach((series, index) => {
        const seriesPath = `${path}.${index}`;
        validateRunDerivedSeries(series, seriesPath, issues);
        const id = typeof series === 'object' && series !== null ? (series as Record<string, unknown>)['id'] : undefined;
        if (typeof id === 'number' && Number.isInteger(id) && id > 0) {
            if (seen.has(id)) {
                issues.push({
                    severity: 'error',
                    category: 'run',
                    code: 'duplicate-id',
                    message: `${seriesPath}.id ${id} is used more than once in this run.`,
                    path: `${seriesPath}.id`,
                    suggestion: 'Save each series with its own id.'
                });
            }
            seen.add(id);
        }
    });
}

/**
 * Validate the recorded run history: an optional array capped at
 * {@link FESTIM_MAX_RUN_HISTORY} with positive unique entry ids, parseable
 * timestamps, and finite summary values. Run-level derived series are bounded
 * to {@link FESTIM_MAX_RUN_DERIVED_SERIES} per run. Artifact paths are refused.
 */
function validateRunHistory(history: unknown, issues: FestimValidationIssue[]): void {
    if (!Array.isArray(history)) {
        issues.push({
            severity: 'error',
            category: 'run',
            code: 'invalid-run-history',
            message: 'runHistory must be a list of recorded run summaries.',
            path: 'runHistory',
            suggestion: 'Remove the section or keep the recorded run list.'
        });
        return;
    }
    if (history.length > FESTIM_MAX_RUN_HISTORY) {
        issues.push({
            severity: 'error',
            category: 'run',
            code: 'run-history-too-long',
            message: `runHistory holds ${history.length} runs; at most ${FESTIM_MAX_RUN_HISTORY} are kept.`,
            path: 'runHistory',
            suggestion: 'Clear the history or remove the oldest runs; new recordings drop the oldest entry.'
        });
    }
    checkIds(
        history.filter((entry): entry is { id?: number } => typeof entry === 'object' && entry !== null && !Array.isArray(entry)),
        'runHistory',
        'run',
        issues
    );
    history.forEach((entry, index) => {
        const path = `runHistory.${(entry as FestimRunHistoryEntry)?.id ?? index}`;
        if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
            issues.push({
                severity: 'error',
                category: 'run',
                code: 'invalid-run-history',
                message: `${path} must be a recorded run summary.`,
                path,
                suggestion: 'Remove the malformed entry.'
            });
            return;
        }
        const record = entry as Record<string, unknown>;
        if (typeof record['id'] === 'number' && Number.isInteger(record['id']) && (record['id'] as number) < 0) {
            issues.push({
                severity: 'error',
                category: 'run',
                code: 'invalid-run-history-id',
                message: `${path} has a negative run id.`,
                path: `${path}.id`,
                suggestion: 'Use a positive integer id; ids are unique within the run history.'
            });
        }
        const recordedAt = record['recordedAt'];
        if (typeof recordedAt !== 'string' || recordedAt.trim().length === 0 || !Number.isFinite(Date.parse(recordedAt))) {
            issues.push({
                severity: 'error',
                category: 'run',
                code: 'invalid-run-history-timestamp',
                message: `${path}.recordedAt must be an ISO timestamp.`,
                path: `${path}.recordedAt`,
                suggestion: 'Record the run with new Date().toISOString().'
            });
        }
        const label = record['label'];
        if (label !== undefined && typeof label !== 'string') {
            issues.push({
                severity: 'error',
                category: 'run',
                code: 'invalid-run-history-label',
                message: `${path}.label must be a string when set.`,
                path: `${path}.label`,
                suggestion: 'Use a short mesh or run label such as coarse, medium, or fine.'
            });
        }
        const finalTime = record['finalTime'];
        if (finalTime !== undefined && (!isFiniteNumber(finalTime) || finalTime < 0)) {
            issues.push({
                severity: 'error',
                category: 'run',
                code: 'invalid-run-history-final-time',
                message: `${path}.finalTime must be a finite number >= 0 when set.`,
                path: `${path}.finalTime`,
                suggestion: 'Record the hydrogen-problem final time used by the run.'
            });
        }
        const processes = record['processes'];
        if (
            processes !== undefined &&
            (typeof processes !== 'number' || !Number.isInteger(processes) || processes < 1 || processes > FESTIM_MAX_MPI_PROCESSES)
        ) {
            issues.push({
                severity: 'error',
                category: 'run',
                code: 'invalid-run-history-processes',
                message: `${path}.processes must be an integer between 1 and ${FESTIM_MAX_MPI_PROCESSES}.`,
                path: `${path}.processes`,
                suggestion: 'Record the MPI process count used by the run.'
            });
        }
        const derivedSeries = record['derivedSeries'];
        if (derivedSeries !== undefined) {
            validateRunDerivedSeriesList(derivedSeries, `${path}.derivedSeries`, issues);
        }
        const rows = record['rows'];
        if (!Array.isArray(rows)) {
            issues.push({
                severity: 'error',
                category: 'run',
                code: 'invalid-run-history-rows',
                message: `${path}.rows must be a list of export summary rows.`,
                path: `${path}.rows`,
                suggestion: 'Record the export summary rows built after the run.'
            });
            return;
        }
        rows.forEach((row, rowIndex) => validateRunHistoryRow(row, `${path}.rows.${rowIndex}`, issues));
    });
}

/** Validate volume and surface subdomains (1D helpers or locator predicates on hand-built meshes). */
function validateSubdomainEntries(state: FestimState, issues: FestimValidationIssue[]): void {
    if (!Array.isArray(state.subdomains)) {
        return;
    }
    const materialIds = new Set<number>();
    if (Array.isArray(state.materials)) {
        for (const material of state.materials) {
            if (Number.isInteger(material.id)) {
                materialIds.add(material.id);
            }
        }
    }
    const meshDim = meshDimensionForValidation(state);
    for (const subdomain of state.subdomains) {
        const subdomainPath = `subdomains.${subdomain.id ?? '?'}`;
        if ((subdomain as FestimSubdomain).dim !== undefined) {
            const dim = (subdomain as FestimSubdomain).dim as number;
            if (!Number.isInteger(dim)) {
                issues.push({
                    severity: 'error',
                    category: 'subdomains',
                    code: 'subdomains.dim-type',
                    message: `Subdomain ${subdomainPath} has a non-integer dim.`,
                    path: subdomainPath,
                    suggestion: 'Give dim as an integer (mesh_dim-1 for a codim-1 manifold).'
                });
            } else if (dim < 0) {
                issues.push({
                    severity: 'error',
                    category: 'subdomains',
                    code: 'subdomains.dim-negative',
                    message: `Subdomain ${subdomainPath} has a negative dim ${dim}.`,
                    path: subdomainPath,
                    suggestion: 'Give a non-negative dim.'
                });
            } else if (meshDim !== undefined) {
                const codim = meshDim - dim;
                const allowed = subdomain.kind === 'volume' ? [0, 1] : [1, 2];
                if (!allowed.includes(codim)) {
                    issues.push({
                        severity: 'error',
                        category: 'subdomains',
                        code: 'subdomains.codim',
                        message: `Subdomain ${subdomainPath} has dim=${dim} in a mesh of dimension ${meshDim}, ie. codimension ${codim}. Only ${allowed.join(
                            ' and '
                        )} are supported for a ${subdomain.kind}.`,
                        path: subdomainPath,
                        suggestion:
                            subdomain.kind === 'volume'
                                ? 'Give dim as mesh_dim or mesh_dim-1 for a codim-0/codim-1 volume.'
                                : 'Give dim as mesh_dim-1 or mesh_dim-2 for a codim-1/codim-2 surface.'
                    });
                }
            }
        }
        if (subdomain.locator !== undefined) {
            const locator = subdomain.locator;
            const locatorPath = `${subdomainPath}.locator`;
            const kinds = new Set<string>(['x-le', 'x-ge', 'x-eq', 'x-between', 'isclose', 'custom']);
            if (!kinds.has(locator.kind)) {
                issues.push({
                    severity: 'error',
                    category: 'subdomains',
                    code: 'invalid-locator',
                    message: `Subdomain ${subdomainPath} uses an unsupported locator kind '${locator.kind}'.`,
                    path: locatorPath,
                    suggestion: 'Use x-le, x-ge, x-eq, x-between, isclose, or custom.'
                });
            } else if (locator.kind === 'x-between') {
                if (!isFiniteNumber(locator.min) || !isFiniteNumber(locator.max) || !(locator.min < locator.max)) {
                    issues.push({
                        severity: 'error',
                        category: 'subdomains',
                        code: 'invalid-locator',
                        message: `Subdomain ${subdomainPath} has an invalid x-between locator; expected min < max.`,
                        path: locatorPath,
                        suggestion: 'Use finite bounds with min < max.'
                    });
                }
            } else if (locator.kind === 'custom') {
                if (typeof locator.expr !== 'string' || locator.expr.trim().length === 0) {
                    issues.push({
                        severity: 'error',
                        category: 'subdomains',
                        code: 'invalid-locator',
                        message: `Subdomain ${subdomainPath} has an empty custom locator expression.`,
                        path: locatorPath,
                        suggestion: 'Provide a coordinate predicate over x.'
                    });
                }
            } else if (!isFiniteNumber(locator.value)) {
                issues.push({
                    severity: 'error',
                    category: 'subdomains',
                    code: 'invalid-locator',
                    message: `Subdomain ${subdomainPath} has an invalid locator threshold.`,
                    path: locatorPath,
                    suggestion: 'Use a finite threshold in metres.'
                });
            }
            if (locator.axis !== undefined && (!Number.isInteger(locator.axis) || locator.axis < 0)) {
                issues.push({
                    severity: 'error',
                    category: 'subdomains',
                    code: 'invalid-locator',
                    message: `Subdomain ${subdomainPath} has an invalid locator axis.`,
                    path: locatorPath,
                    suggestion: 'Use a non-negative integer axis index.'
                });
            }
        }
        if (subdomain.kind === 'volume') {
            if (subdomain.borders !== undefined) {
                const borders = subdomain.borders as unknown;
                if (
                    !Array.isArray(borders) ||
                    borders.length !== 2 ||
                    !isFiniteNumber(borders[0]) ||
                    !isFiniteNumber(borders[1]) ||
                    !(borders[0] < borders[1])
                ) {
                    issues.push({
                        severity: 'error',
                        category: 'subdomains',
                        code: 'invalid-borders',
                        message: `Volume subdomain ${subdomainPath} has invalid borders; expected [x0, x1] with x0 < x1.`,
                        path: `${subdomainPath}.borders`,
                        suggestion: 'Use two finite borders with x0 < x1.'
                    });
                }
            }
            if (subdomain.materialId !== undefined) {
                if (!Number.isInteger(subdomain.materialId) || !materialIds.has(subdomain.materialId)) {
                    issues.push({
                        severity: 'error',
                        category: 'subdomains',
                        code: 'unknown-material',
                        message: `Volume subdomain ${subdomainPath} references unknown material ${subdomain.materialId}.`,
                        path: `${subdomainPath}.materialId`,
                        suggestion: 'Pick a defined material.'
                    });
                }
            }
        }
        if (subdomain.kind === 'surface') {
            if (subdomain.x !== undefined && !isFiniteNumber(subdomain.x)) {
                issues.push({
                    severity: 'error',
                    category: 'subdomains',
                    code: 'invalid-surface-x',
                    message: `Surface subdomain ${subdomainPath} has an invalid x position.`,
                    path: `${subdomainPath}.x`,
                    suggestion: 'Use a finite surface position in metres.'
                });
            }
        }
    }
    const facetIds = new Set<number>();
    for (const entry of state.subdomains) {
        if (entry.kind !== 'surface' || entry.dim !== undefined) {
            continue;
        }
        if (Number.isInteger(entry.id)) {
            facetIds.add(entry.id);
        }
    }
    for (const entry of state.subdomains) {
        if (entry.dim === undefined || !Number.isInteger(entry.id)) {
            continue;
        }
        if (facetIds.has(entry.id)) {
            issues.push({
                severity: 'error',
                category: 'subdomains',
                code: 'subdomains.facet-duplicate',
                message: `Subdomain id ${entry.id} is not unique; codim-1 manifolds and surface subdomains share the facet namespace.`,
                path: `subdomains.${entry.id}`,
                suggestion: 'Make facet ids unique across manifolds, interfaces, and surfaces.'
            });
        } else {
            facetIds.add(entry.id);
        }
    }
    if (Array.isArray(state.interfaces)) {
        for (const entry of state.interfaces) {
            if (!Number.isInteger(entry.id)) {
                continue;
            }
            if (facetIds.has(entry.id)) {
                issues.push({
                    severity: 'error',
                    category: 'interfaces',
                    code: 'subdomains.facet-duplicate',
                    message: `Interface id ${entry.id} is not unique; codim-1 manifolds, interfaces, and surfaces share the facet namespace.`,
                    path: `interfaces.${entry.id}`,
                    suggestion: 'Make facet ids unique across manifolds, interfaces, and surfaces.'
                });
            } else {
                facetIds.add(entry.id);
            }
        }
    }
    const meshKind = Array.isArray(state.mesh) && state.mesh[0] !== undefined ? state.mesh[0].kind : undefined;
    if (meshKind === 'dolfinx') {
        const volumes = state.subdomains.filter((entry) => entry.kind === 'volume');
        const surfaces = state.subdomains.filter((entry) => entry.kind === 'surface');
        const bareVolumes = volumes.filter((entry) => entry.locator === undefined && entry.borders === undefined);
        const bareSurfaces = surfaces.filter((entry) => entry.locator === undefined && entry.x === undefined);
        if (bareVolumes.length > 1) {
            issues.push({
                severity: 'error',
                category: 'subdomains',
                code: 'missing-locator',
                message: 'Volume subdomain must have a locator if several subdomains are defined.',
                path: 'subdomains',
                suggestion: 'Give every volume but one a locator predicate over x.'
            });
        }
        if (bareSurfaces.length > 1) {
            issues.push({
                severity: 'error',
                category: 'subdomains',
                code: 'missing-locator',
                message: 'Surface subdomain must have a locator if several subdomains are defined.',
                path: 'subdomains',
                suggestion: 'Give every surface but one a locator predicate over x.'
            });
        }
    }
}

/** Check that volume borders tile each mesh block contiguously and match the block borders. */
function validateBordersTiling(state: FestimState, issues: FestimValidationIssue[]): void {
    if (!Array.isArray(state.mesh) || state.mesh.length !== 1 || !Array.isArray(state.subdomains)) {
        return;
    }
    const mesh = state.mesh[0];
    if (!mesh || mesh.kind !== 'mesh1d') {
        return;
    }
    let domains: Array<[number, number]> = [];
    if (mesh.vertices !== undefined) {
        if (!isValidVertexList(mesh.vertices)) {
            return;
        }
        domains = [[mesh.vertices[0], mesh.vertices[mesh.vertices.length - 1]]];
    } else if (mesh.blocks !== undefined) {
        if (!Array.isArray(mesh.blocks) || mesh.blocks.length === 0 || mesh.blocks.some((block) => !isValidVertexList(block))) {
            return;
        }
        domains = (mesh.blocks as number[][]).map((block) => [block[0], block[block.length - 1]]);
    } else {
        return;
    }
    const withBorders = state.subdomains
        .filter((entry) => entry.kind === 'volume' && Array.isArray(entry.borders))
        .map((entry) => entry.borders as [number, number])
        .filter(
            (borders) =>
                Array.isArray(borders) &&
                borders.length === 2 &&
                isFiniteNumber(borders[0]) &&
                isFiniteNumber(borders[1]) &&
                borders[0] < borders[1]
        )
        .sort((a, b) => a[0] - b[0]);
    if (withBorders.length === 0) {
        return;
    }
    const remaining = [...withBorders];
    for (const [domainMin, domainMax] of domains) {
        const inBlock = remaining.filter((borders) => domainMin <= borders[0] && borders[1] <= domainMax);
        for (const borders of inBlock) {
            remaining.splice(remaining.indexOf(borders), 1);
        }
        if (inBlock.length === 0) {
            issues.push({
                severity: 'error',
                category: 'subdomains',
                code: 'invalid-tiling',
                message: 'borders dont match domain borders',
                path: 'subdomains',
                suggestion: 'Tile each mesh block exactly from its first to its last vertex.'
            });
            continue;
        }
        if (!numbersClose(inBlock[0][0], domainMin) || !numbersClose(inBlock[inBlock.length - 1][1], domainMax)) {
            issues.push({
                severity: 'error',
                category: 'subdomains',
                code: 'invalid-tiling',
                message: 'Volume subdomain borders do not match the mesh domain borders.',
                path: 'subdomains',
                suggestion: 'Make the volume borders tile each mesh block contiguously.'
            });
            continue;
        }
        for (let index = 1; index < inBlock.length; index++) {
            if (!numbersClose(inBlock[index - 1][1], inBlock[index][0])) {
                issues.push({
                    severity: 'error',
                    category: 'subdomains',
                    code: 'invalid-tiling',
                    message: 'Volume subdomain borders do not tile the mesh contiguously.',
                    path: 'subdomains',
                    suggestion: 'Make consecutive volume borders share the same edge.'
                });
                break;
            }
        }
    }
    if (remaining.length > 0) {
        issues.push({
            severity: 'error',
            category: 'subdomains',
            code: 'invalid-tiling',
            message: 'Volume subdomain borders do not match the mesh domain borders.',
            path: 'subdomains',
            suggestion: 'Each volume subdomain must lie inside a single mesh block.'
        });
    }
}

/** Validate Arrhenius materials (single-species or per-species maps with paired-key equality). */
function validateMaterialEntries(state: FestimState, issues: FestimValidationIssue[]): void {
    if (!Array.isArray(state.materials)) {
        return;
    }
    const heatOnly = isHeatOnlyProject(state);
    checkDuplicateNames(state.materials, 'materials', 'materials', issues);
    const speciesNames = new Set<string>();
    if (Array.isArray(state.species)) {
        for (const species of state.species) {
            if (typeof species.name === 'string' && species.name.trim().length > 0) {
                speciesNames.add(species.name);
            }
        }
    }
    const checkPair = (
        materialPath: string,
        fieldA: string,
        valueA: number | Record<string, number> | undefined,
        fieldB: string,
        valueB: number | Record<string, number> | undefined,
        minA: number,
        minB: number
    ): boolean => {
        const aDict = isRecordValue(valueA);
        const bDict = isRecordValue(valueB);
        if (aDict && bDict) {
            const keysA = Object.keys(valueA as Record<string, number>).sort();
            const keysB = Object.keys(valueB as Record<string, number>).sort();
            if (keysA.length !== keysB.length || keysA.some((key, index) => key !== keysB[index])) {
                issues.push({
                    severity: 'error',
                    category: 'materials',
                    code: 'mismatched-material-keys',
                    message: `Material ${materialPath} uses per-species maps for '${fieldA}' and '${fieldB}' with different species keys.`,
                    path: materialPath,
                    suggestion: 'Use the same species keys in both maps.'
                });
                return false;
            }
            if (speciesNames.size === 0) {
                issues.push({
                    severity: 'error',
                    category: 'materials',
                    code: 'missing-species-for-dict-material',
                    message: `Material ${materialPath} uses per-species maps for '${fieldA}'/'${fieldB}' without any species to resolve them.`,
                    path: materialPath,
                    suggestion: 'Define the species the maps are keyed by.'
                });
                return false;
            }
            for (const key of keysA) {
                if (!speciesNames.has(key)) {
                    issues.push({
                        severity: 'error',
                        category: 'materials',
                        code: 'unknown-species-key',
                        message: `Material ${materialPath} uses unknown species key '${key}' for '${fieldA}'/'${fieldB}'.`,
                        path: materialPath,
                        suggestion: 'Key per-species maps by defined species names.'
                    });
                }
            }
            for (const [field, record, min] of [
                [fieldA, valueA as Record<string, number>, minA],
                [fieldB, valueB as Record<string, number>, minB]
            ] as const) {
                for (const [key, entry] of Object.entries(record)) {
                    if (!isFiniteNumber(entry) || entry < min || (min > 0 && entry <= 0)) {
                        issues.push({
                            severity: 'error',
                            category: 'materials',
                            code: 'invalid-material-value',
                            message: `Material ${materialPath} has an invalid '${field}' value for species '${key}'.`,
                            path: `${materialPath}.${field}`,
                            suggestion: 'Use finite per-species values.'
                        });
                    }
                }
            }
            return true;
        }
        if (aDict !== bDict) {
            issues.push({
                severity: 'error',
                category: 'materials',
                code: 'mixed-material-form',
                message: `Material ${materialPath} mixes a per-species map and a single number for '${fieldA}'/'${fieldB}'.`,
                path: materialPath,
                suggestion: 'Use single numbers for both, or per-species maps for both.'
            });
            return false;
        }
        return typeof valueA === 'number' && typeof valueB === 'number';
    };
    for (const material of state.materials) {
        const materialPath = `materials.${material.id ?? '?'}`;
        const hasDiffusion = (() => {
            const ok = checkPair(materialPath, 'd0', material.d0, 'eD', material.eD, 0, 0);
            if (ok && typeof material.d0 === 'number' && typeof material.eD === 'number') {
                if (!isFiniteNumber(material.d0) || (material.d0 as number) <= 0) {
                    issues.push({
                        severity: 'error',
                        category: 'materials',
                        code: 'invalid-d0',
                        message: `Material ${materialPath} has an invalid D_0.`,
                        path: `${materialPath}.d0`,
                        suggestion: 'Use a positive D_0 in m^2/s.'
                    });
                }
                if (!isFiniteNumber(material.eD) || (material.eD as number) < 0) {
                    issues.push({
                        severity: 'error',
                        category: 'materials',
                        code: 'invalid-ed',
                        message: `Material ${materialPath} has an invalid E_D.`,
                        path: `${materialPath}.eD`,
                        suggestion: 'Use a non-negative E_D in eV.'
                    });
                }
                return true;
            }
            return ok;
        })();
        if (!heatOnly && !hasDiffusion && !isRecordValue(material.d0) && !isRecordValue(material.eD)) {
            issues.push({
                severity: 'error',
                category: 'materials',
                code: 'missing-diffusion',
                message: `Material ${materialPath} is missing diffusion values D_0 / E_D.`,
                path: materialPath,
                suggestion: 'Provide single-species D_0 (m^2/s) and E_D (eV).'
            });
        }
        if (material.solubilityLaw !== undefined) {
            if (material.solubilityLaw !== 'sievert' && material.solubilityLaw !== 'henry' && material.solubilityLaw !== 'none') {
                issues.push({
                    severity: 'error',
                    category: 'materials',
                    code: 'invalid-solubility-law',
                    message: `Material ${materialPath} has an unsupported solubility law.`,
                    path: `${materialPath}.solubilityLaw`,
                    suggestion: 'Use sievert, henry, or none.'
                });
            } else if (material.solubilityLaw === 'sievert' || material.solubilityLaw === 'henry') {
                const hasSolubility = checkPair(materialPath, 'kS0', material.kS0, 'eKS', material.eKS, 0, 0);
                if (!hasSolubility && !isRecordValue(material.kS0) && !isRecordValue(material.eKS)) {
                    issues.push({
                        severity: 'error',
                        category: 'materials',
                        code: 'missing-solubility',
                        message: `Material ${materialPath} uses solubility law '${material.solubilityLaw}' without K_S_0 / E_K_S.`,
                        path: materialPath,
                        suggestion: 'Provide single-species solubility values.'
                    });
                } else if (typeof material.kS0 === 'number' && typeof material.eKS === 'number') {
                    if (!isFiniteNumber(material.kS0) || (material.kS0 as number) <= 0) {
                        issues.push({
                            severity: 'error',
                            category: 'materials',
                            code: 'invalid-ks0',
                            message: `Material ${materialPath} has an invalid K_S_0.`,
                            path: `${materialPath}.kS0`,
                            suggestion: 'Use a positive K_S_0.'
                        });
                    }
                    if (!isFiniteNumber(material.eKS) || (material.eKS as number) < 0) {
                        issues.push({
                            severity: 'error',
                            category: 'materials',
                            code: 'invalid-eks',
                            message: `Material ${materialPath} has an invalid E_K_S.`,
                            path: `${materialPath}.eKS`,
                            suggestion: 'Use a non-negative E_K_S in eV.'
                        });
                    }
                }
            }
        }
        for (const [field, value, code, unit] of [
            ['thermalConductivity', material.thermalConductivity, 'invalid-thermal-conductivity', 'W/m/K'],
            ['density', material.density, 'invalid-density', 'kg/m^3'],
            ['heatCapacity', material.heatCapacity, 'invalid-heat-capacity', 'J/kg/K']
        ] as const) {
            if (value === undefined) {
                continue;
            }
            if (typeof value === 'number') {
                if (!isFiniteNumber(value) || value <= 0) {
                    issues.push({
                        severity: 'error',
                        category: 'materials',
                        code,
                        message: `Material ${materialPath} has an invalid ${field}.`,
                        path: `${materialPath}.${field}`,
                        suggestion: `Use a positive ${field} in ${unit}.`
                    });
                }
            } else if (isCallableValue(value)) {
                if (!callableExprOk(value)) {
                    issues.push({
                        severity: 'error',
                        category: 'materials',
                        code,
                        message: `Material ${materialPath} has an empty ${field} expression.`,
                        path: `${materialPath}.${field}`,
                        suggestion: 'Provide a non-empty callable-of-T expression.'
                    });
                } else if (!argsWithin(value, ['T'])) {
                    issues.push({
                        severity: 'error',
                        category: 'materials',
                        code: 'invalid-thermal-callable',
                        message: `Material ${materialPath} uses a ${field} callable that is not a function of T only.`,
                        path: `${materialPath}.${field}`,
                        suggestion: 'Use a callable of T only.'
                    });
                }
            } else {
                issues.push({
                    severity: 'error',
                    category: 'materials',
                    code,
                    message: `Material ${materialPath} has an invalid ${field}.`,
                    path: `${materialPath}.${field}`,
                    suggestion: `Use a positive ${field} in ${unit}.`
                });
            }
        }
    }
}

/** Validate species entries. */
function validateSpeciesEntries(state: FestimState, issues: FestimValidationIssue[]): void {
    if (!Array.isArray(state.species)) {
        return;
    }
    checkDuplicateNames(state.species, 'species', 'species', issues);
    for (const species of state.species) {
        const speciesPath = `species.${species.id ?? '?'}`;
        if (typeof species.name !== 'string' || species.name.trim().length === 0) {
            issues.push({
                severity: 'error',
                category: 'species',
                code: 'missing-species-name',
                message: `Species ${speciesPath} is missing a name.`,
                path: speciesPath,
                suggestion: 'Provide a unique species name.'
            });
        }
        if (species.mobile !== undefined && typeof species.mobile !== 'boolean') {
            issues.push({
                severity: 'error',
                category: 'species',
                code: 'invalid-species-mobility',
                message: `Species ${speciesPath} has an invalid mobility flag.`,
                path: `${speciesPath}.mobile`,
                suggestion: 'Mark the species mobile or immobile.'
            });
        }
    }
}

/** Validate particle and heat sources (species-dependent values, implantation, heat temp-independence). */
function validateSourceEntries(state: FestimState, issues: FestimValidationIssue[]): void {
    if (!Array.isArray(state.sources)) {
        return;
    }
    const { volumeIds, speciesIds } = idSets(state);
    for (const source of state.sources) {
        const sourcePath = `sources.${source.id ?? '?'}`;
        if (source.kind !== 'particle' && source.kind !== 'heat') {
            issues.push({
                severity: 'error',
                category: 'sources',
                code: 'unsupported-source-kind',
                message: `Source ${sourcePath} uses kind '${source.kind}'.`,
                path: sourcePath,
                suggestion: 'Use a particle or heat source.'
            });
            continue;
        }
        const implantation = source.implantation ?? (valueField(source, 'implantation') as FestimImplantationDescriptor | undefined);
        if (implantation !== undefined) {
            if (source.kind !== 'particle') {
                issues.push({
                    severity: 'error',
                    category: 'sources',
                    code: 'invalid-implantation',
                    message: `Source ${sourcePath} is a heat source with an implantation descriptor.`,
                    path: `${sourcePath}.implantation`,
                    suggestion: 'Use implantation only for particle sources.'
                });
            } else if (
                !isFiniteNumber(implantation.phi) ||
                implantation.phi <= 0 ||
                !isFiniteNumber(implantation.rP) ||
                !isFiniteNumber(implantation.sigma) ||
                implantation.sigma <= 0
            ) {
                issues.push({
                    severity: 'error',
                    category: 'sources',
                    code: 'invalid-implantation',
                    message: `Source ${sourcePath} has an invalid implantation descriptor (phi, R_p, sigma).`,
                    path: `${sourcePath}.implantation`,
                    suggestion: 'Use positive phi and sigma with a finite projected range.'
                });
            }
        }
        const value = valueField(source, 'value');
        if (value !== undefined) {
            validateGenericValue(value, `${sourcePath}.value`, 'sources', ['x', 't', 'T'], 'unsupported-source-value', issues);
            if (source.kind === 'heat' && (isCallableValue(value) || isTCallableValue(value))) {
                const args = callableArgs(value);
                if (
                    (args !== undefined && args.includes('T')) ||
                    (isTCallableValue(value) && containsSpatialOrThermalVariable((value as FestimTCallableValue).expr))
                ) {
                    issues.push({
                        severity: 'error',
                        category: 'sources',
                        code: 'temperature-dependent-heat-source',
                        message: `Source ${sourcePath} is a heat source that depends on temperature.`,
                        path: `${sourcePath}.value`,
                        suggestion: 'Use a temperature-independent heat-source value.'
                    });
                }
            }
        }
        const dependent = valueField(source, 'speciesDependentValue', 'species_dependent_value') as Record<string, unknown> | undefined;
        if (dependent !== undefined) {
            if (!isRecordValue(dependent)) {
                issues.push({
                    severity: 'error',
                    category: 'sources',
                    code: 'invalid-species-dependent-value',
                    message: `Source ${sourcePath} has an invalid species-dependent value.`,
                    path: `${sourcePath}.speciesDependentValue`,
                    suggestion: 'Map callable argument names to values.'
                });
            } else {
                for (const [key, entry] of Object.entries(dependent)) {
                    if (key.trim().length === 0) {
                        issues.push({
                            severity: 'error',
                            category: 'sources',
                            code: 'invalid-species-dependent-value',
                            message: `Source ${sourcePath} has an empty species-dependent key.`,
                            path: `${sourcePath}.speciesDependentValue`,
                            suggestion: 'Use a callable argument name as the key.'
                        });
                    }
                    validateGenericValue(
                        entry,
                        `${sourcePath}.speciesDependentValue.${key}`,
                        'sources',
                        ['x', 't', 'T'],
                        'unsupported-source-value',
                        issues
                    );
                }
            }
        }
        if (source.volumeId !== undefined) {
            if (!Number.isInteger(source.volumeId) || !volumeIds.has(source.volumeId)) {
                issues.push({
                    severity: 'error',
                    category: 'sources',
                    code: 'unknown-volume',
                    message: `Source ${sourcePath} references unknown volume ${source.volumeId}.`,
                    path: `${sourcePath}.volumeId`,
                    suggestion: 'Pick a defined volume subdomain.'
                });
            }
        }
        if (source.speciesId !== undefined) {
            if (!Number.isInteger(source.speciesId) || !speciesIds.has(source.speciesId)) {
                issues.push({
                    severity: 'error',
                    category: 'sources',
                    code: 'unknown-species',
                    message: `Source ${sourcePath} references unknown species ${source.speciesId}.`,
                    path: `${sourcePath}.speciesId`,
                    suggestion: 'Pick a defined species.'
                });
            }
        }
    }
}

/** Validate implicit species entries. */
function validateImplicitSpeciesEntries(state: FestimState, issues: FestimValidationIssue[]): void {
    if (state.implicitSpecies === undefined) {
        return;
    }
    if (!Array.isArray(state.implicitSpecies)) {
        return;
    }
    const { speciesIds } = idSets(state);
    for (const entry of state.implicitSpecies) {
        const entryPath = `implicitSpecies.${entry.id ?? '?'}`;
        const n = valueField(entry, 'n');
        if (n === undefined) {
            issues.push({
                severity: 'error',
                category: 'implicitSpecies',
                code: 'missing-implicit-density',
                message: `Implicit species ${entryPath} is missing trap density n.`,
                path: entryPath,
                suggestion: 'Provide a constant or callable trap density.'
            });
        } else {
            validateGenericValue(n, `${entryPath}.n`, 'implicitSpecies', ['x', 't', 'T'], 'invalid-implicit-density', issues);
        }
        if (Array.isArray(entry.others)) {
            for (const other of entry.others) {
                if (!Number.isInteger(other) || !speciesIds.has(other)) {
                    issues.push({
                        severity: 'error',
                        category: 'implicitSpecies',
                        code: 'unknown-species',
                        message: `Implicit species ${entryPath} references unknown species ${other}.`,
                        path: `${entryPath}.others`,
                        suggestion: 'Pick defined species.'
                    });
                }
            }
        }
    }
}

/** Validate trap entries. */
function validateTrapEntries(state: FestimState, issues: FestimValidationIssue[]): void {
    if (state.traps === undefined) {
        return;
    }
    if (!Array.isArray(state.traps)) {
        return;
    }
    const { volumeIds } = idSets(state);
    const mobileById = new Map<number, FestimSpecies>();
    if (Array.isArray(state.species)) {
        for (const species of state.species) {
            if (Number.isInteger(species.id)) {
                mobileById.set(species.id, species);
            }
        }
    }
    for (const trap of state.traps) {
        const trapPath = `traps.${trap.id ?? '?'}`;
        const mobileSpeciesId = numericField(trap, 'mobileSpeciesId', 'mobile_species_id', 'mobileSpecies', 'speciesId', 'species_id');
        const k0 = numericField(trap, 'k0', 'k_0', 'k0Value');
        const eK = numericField(trap, 'eK', 'e_k', 'Ek', 'E_k');
        const p0 = numericField(trap, 'p0', 'p_0');
        const eP = numericField(trap, 'eP', 'e_p', 'Ep', 'E_p');
        const n = numericField(trap, 'n');
        const volumeId = numericField(trap, 'volumeId', 'volume_id', 'volume');
        if (mobileSpeciesId === undefined || !mobileById.has(mobileSpeciesId)) {
            issues.push({
                severity: 'error',
                category: 'traps',
                code: 'unknown-species',
                message: `Trap ${trapPath} references unknown mobile species ${mobileSpeciesId ?? '?'}.`,
                path: `${trapPath}.mobileSpeciesId`,
                suggestion: 'Pick a defined mobile species.'
            });
        } else if (mobileById.get(mobileSpeciesId as number)?.mobile === false) {
            issues.push({
                severity: 'error',
                category: 'traps',
                code: 'invalid-trap-mobile-species',
                message: `Trap ${trapPath} binds immobile species ${mobileSpeciesId}.`,
                path: `${trapPath}.mobileSpeciesId`,
                suggestion: 'Pick a mobile species for the trap.'
            });
        }
        if (k0 === undefined || k0 <= 0) {
            issues.push({
                severity: 'error',
                category: 'traps',
                code: 'invalid-k0',
                message: `Trap ${trapPath} has an invalid k_0.`,
                path: `${trapPath}.k0`,
                suggestion: 'Use a positive capture pre-exponential.'
            });
        }
        if (eK === undefined || eK < 0) {
            issues.push({
                severity: 'error',
                category: 'traps',
                code: 'invalid-ek',
                message: `Trap ${trapPath} has an invalid E_k.`,
                path: `${trapPath}.eK`,
                suggestion: 'Use a non-negative capture activation energy.'
            });
        }
        if ((p0 === undefined) !== (eP === undefined)) {
            issues.push({
                severity: 'error',
                category: 'traps',
                code: 'invalid-trap-detrap',
                message: `Trap ${trapPath} sets only one of p_0 / E_p.`,
                path: trapPath,
                suggestion: 'Set both p_0 and E_p, or neither.'
            });
        }
        if (p0 !== undefined && p0 <= 0) {
            issues.push({
                severity: 'error',
                category: 'traps',
                code: 'invalid-p0',
                message: `Trap ${trapPath} has an invalid p_0.`,
                path: `${trapPath}.p0`,
                suggestion: 'Use a positive detrapping pre-exponential.'
            });
        }
        if (eP !== undefined && eP < 0) {
            issues.push({
                severity: 'error',
                category: 'traps',
                code: 'invalid-ep',
                message: `Trap ${trapPath} has an invalid E_p.`,
                path: `${trapPath}.eP`,
                suggestion: 'Use a non-negative detrapping activation energy.'
            });
        }
        if (n !== undefined && n < 0) {
            issues.push({
                severity: 'error',
                category: 'traps',
                code: 'invalid-trap-density',
                message: `Trap ${trapPath} has an invalid trap density n.`,
                path: `${trapPath}.n`,
                suggestion: 'Use a non-negative trap density.'
            });
        }
        if (volumeId !== undefined && !volumeIds.has(volumeId)) {
            issues.push({
                severity: 'error',
                category: 'traps',
                code: 'unknown-volume',
                message: `Trap ${trapPath} references unknown volume ${volumeId}.`,
                path: `${trapPath}.volumeId`,
                suggestion: 'Pick a defined volume subdomain.'
            });
        }
    }
}

/** Validate reaction entries (all four reaction classes). */
function validateReactionEntries(state: FestimState, issues: FestimValidationIssue[]): void {
    if (!Array.isArray(state.reactions)) {
        return;
    }
    const { volumeIds, speciesIds } = idSets(state);
    const speciesByName = new Map<string, number>();
    if (Array.isArray(state.species)) {
        for (const species of state.species) {
            if (typeof species.name === 'string' && Number.isInteger(species.id)) {
                speciesByName.set(species.name, species.id);
            }
        }
    }
    for (const reaction of state.reactions) {
        const reactionPath = `reactions.${reaction.id ?? '?'}`;
        if (reaction.kind !== 'arrhenius' && reaction.kind !== 'generic' && reaction.kind !== 'base' && reaction.kind !== 'decay') {
            issues.push({
                severity: 'error',
                category: 'reactions',
                code: 'unsupported-reaction-kind',
                message: `Reaction ${reactionPath} uses kind '${reaction.kind}'.`,
                path: reactionPath,
                suggestion: 'Use an arrhenius, generic, base, or decay reaction.'
            });
            continue;
        }
        const { reactants, products } = reactionSides(reaction);
        for (const speciesId of [...reactants, ...products]) {
            if (!Number.isInteger(speciesId) || !speciesIds.has(speciesId)) {
                issues.push({
                    severity: 'error',
                    category: 'reactions',
                    code: 'unknown-species',
                    message: `Reaction ${reactionPath} references unknown species ${speciesId}.`,
                    path: reactionPath,
                    suggestion: 'Pick defined species.'
                });
            }
        }
        const volumeId = numericField(reaction, 'volumeId', 'volume_id', 'volume');
        if (volumeId !== undefined && !volumeIds.has(volumeId)) {
            issues.push({
                severity: 'error',
                category: 'reactions',
                code: 'unknown-volume',
                message: `Reaction ${reactionPath} references unknown volume ${volumeId}.`,
                path: `${reactionPath}.volumeId`,
                suggestion: 'Pick a defined volume subdomain.'
            });
        }
        const k0 = numericField(reaction, 'k0', 'k_0');
        const eK = numericField(reaction, 'eK', 'e_k', 'Ek', 'E_k');
        const p0 = numericField(reaction, 'p0', 'p_0');
        const eP = numericField(reaction, 'eP', 'e_p', 'Ep', 'E_p');
        const halfLife = numericField(reaction, 'halfLife', 'half_life', 'half_life_s');
        const forwardRate = valueField(reaction, 'forwardRate', 'forward_rate', 'forward');
        const backwardRate = valueField(reaction, 'backwardRate', 'backward_rate', 'backward');
        const reactionRate = valueField(reaction, 'reactionRate', 'reaction_rate', 'rate');
        const argToSpeciesRaw = valueField(reaction, 'argToSpecies', 'arg_to_species') as Record<string, unknown> | undefined;
        if (reaction.kind === 'arrhenius') {
            if (k0 !== undefined && k0 <= 0) {
                issues.push({
                    severity: 'error',
                    category: 'reactions',
                    code: 'invalid-k0',
                    message: `Reaction ${reactionPath} has an invalid k_0.`,
                    path: `${reactionPath}.k0`,
                    suggestion: 'Use a positive forward pre-exponential.'
                });
            }
            if (eK !== undefined && eK < 0) {
                issues.push({
                    severity: 'error',
                    category: 'reactions',
                    code: 'invalid-ek',
                    message: `Reaction ${reactionPath} has an invalid E_k.`,
                    path: `${reactionPath}.eK`,
                    suggestion: 'Use a non-negative forward activation energy.'
                });
            }
            const hasProduct = products.length > 0;
            if (!hasProduct && (p0 !== undefined || eP !== undefined)) {
                issues.push({
                    severity: 'error',
                    category: 'reactions',
                    code: 'invalid-p0-without-product',
                    message: `Reaction ${reactionPath} sets p_0 / E_p without a product.`,
                    path: reactionPath,
                    suggestion: 'Remove p_0 / E_p, or add a product species.'
                });
            }
            if (hasProduct && (p0 === undefined || eP === undefined)) {
                issues.push({
                    severity: 'error',
                    category: 'reactions',
                    code: 'missing-p0-with-product',
                    message: `Reaction ${reactionPath} has a product but no p_0 / E_p.`,
                    path: reactionPath,
                    suggestion: 'Provide p_0 and E_p for the backward rate.'
                });
            }
            if (p0 !== undefined && p0 <= 0) {
                issues.push({
                    severity: 'error',
                    category: 'reactions',
                    code: 'invalid-p0',
                    message: `Reaction ${reactionPath} has an invalid p_0.`,
                    path: `${reactionPath}.p0`,
                    suggestion: 'Use a positive backward pre-exponential.'
                });
            }
            if (eP !== undefined && eP < 0) {
                issues.push({
                    severity: 'error',
                    category: 'reactions',
                    code: 'invalid-ep',
                    message: `Reaction ${reactionPath} has an invalid E_p.`,
                    path: `${reactionPath}.eP`,
                    suggestion: 'Use a non-negative backward activation energy.'
                });
            }
        }
        if (reaction.kind === 'generic') {
            if (forwardRate === undefined) {
                issues.push({
                    severity: 'error',
                    category: 'reactions',
                    code: 'missing-forward-rate',
                    message: `Reaction ${reactionPath} is missing a forward rate.`,
                    path: `${reactionPath}.forwardRate`,
                    suggestion: 'Provide the forward reaction rate.'
                });
            } else {
                validateGenericValue(
                    forwardRate,
                    `${reactionPath}.forwardRate`,
                    'reactions',
                    ['x', 't', 'T'],
                    'invalid-forward-rate',
                    issues
                );
            }
            if (backwardRate !== undefined) {
                validateGenericValue(
                    backwardRate,
                    `${reactionPath}.backwardRate`,
                    'reactions',
                    ['x', 't', 'T'],
                    'invalid-backward-rate',
                    issues
                );
            }
        }
        if (reaction.kind === 'base') {
            if (reactionRate === undefined) {
                issues.push({
                    severity: 'error',
                    category: 'reactions',
                    code: 'missing-reaction-rate',
                    message: `Reaction ${reactionPath} is missing a net reaction rate.`,
                    path: `${reactionPath}.reactionRate`,
                    suggestion: 'Provide the net reaction rate.'
                });
            } else {
                validateGenericValue(
                    reactionRate,
                    `${reactionPath}.reactionRate`,
                    'reactions',
                    ['x', 't', 'T'],
                    'invalid-reaction-rate',
                    issues
                );
            }
        }
        if (reaction.kind === 'decay') {
            if (halfLife === undefined || !isFiniteNumber(halfLife) || halfLife <= 0) {
                issues.push({
                    severity: 'error',
                    category: 'reactions',
                    code: 'invalid-half-life',
                    message: `Reaction ${reactionPath} has an invalid half-life.`,
                    path: `${reactionPath}.halfLife`,
                    suggestion: 'Use a positive half-life in seconds.'
                });
            }
            if (reactants.length > 1) {
                issues.push({
                    severity: 'error',
                    category: 'reactions',
                    code: 'invalid-decay-reactant',
                    message: `Reaction ${reactionPath} decays more than one reactant.`,
                    path: reactionPath,
                    suggestion: 'Use a single reactant for decay.'
                });
            }
        }
        if (argToSpeciesRaw !== undefined) {
            if (!isRecordValue(argToSpeciesRaw)) {
                issues.push({
                    severity: 'error',
                    category: 'reactions',
                    code: 'invalid-arg-to-species',
                    message: `Reaction ${reactionPath} has an invalid arg_to_species mapping.`,
                    path: `${reactionPath}.argToSpecies`,
                    suggestion: 'Map callable argument names to species ids.'
                });
            } else {
                const rateText = [forwardRate, backwardRate, reactionRate]
                    .map((entry) =>
                        typeof entry === 'object' && entry !== null ? String((entry as Record<string, unknown>)['expr'] ?? '') : ''
                    )
                    .join(' ');
                for (const [key, speciesId] of Object.entries(argToSpeciesRaw)) {
                    if (typeof speciesId !== 'number' || !Number.isInteger(speciesId) || !speciesIds.has(speciesId)) {
                        issues.push({
                            severity: 'error',
                            category: 'reactions',
                            code: 'unknown-species',
                            message: `Reaction ${reactionPath} maps arg_to_species '${key}' to unknown species ${String(speciesId)}.`,
                            path: `${reactionPath}.argToSpecies`,
                            suggestion: 'Pick defined species.'
                        });
                        continue;
                    }
                    const namedSpeciesId = speciesByName.get(key);
                    if (namedSpeciesId !== undefined && namedSpeciesId !== speciesId) {
                        issues.push({
                            severity: 'error',
                            category: 'reactions',
                            code: 'double-mapping',
                            message: `Reaction ${reactionPath} double-maps argument '${key}' to a different species.`,
                            path: `${reactionPath}.argToSpecies`,
                            suggestion: 'Map each callable argument to one species.'
                        });
                    } else if (rateText.length > 0 && !rateText.includes(key) && namedSpeciesId === undefined) {
                        issues.push({
                            severity: 'warning',
                            category: 'reactions',
                            code: 'unused-arg-to-species',
                            message: `Reaction ${reactionPath} maps unused arg_to_species key '${key}'.`,
                            path: `${reactionPath}.argToSpecies`,
                            suggestion: 'Remove the unused mapping or use it in a rate expression.'
                        });
                    }
                }
            }
        }
    }
}

/** Validate initial conditions (concentration callables, `x`-only temperature callables, species-dependent values). */
function validateInitialConditionEntries(state: FestimState, issues: FestimValidationIssue[]): void {
    if (!Array.isArray(state.initialConditions)) {
        return;
    }
    const { volumeIds, speciesIds } = idSets(state);
    for (const entry of state.initialConditions) {
        const entryPath = `initialConditions.${entry.id ?? '?'}`;
        if (entry.kind !== 'concentration' && entry.kind !== 'temperature') {
            issues.push({
                severity: 'error',
                category: 'initialConditions',
                code: 'unsupported-initial-condition-kind',
                message: `Initial condition ${entryPath} uses kind '${entry.kind}'.`,
                path: entryPath,
                suggestion: 'Use a concentration or temperature initial condition.'
            });
            continue;
        }
        if (entry.volumeId !== undefined && !volumeIds.has(entry.volumeId)) {
            issues.push({
                severity: 'error',
                category: 'initialConditions',
                code: 'unknown-volume',
                message: `Initial condition ${entryPath} references unknown volume ${entry.volumeId}.`,
                path: `${entryPath}.volumeId`,
                suggestion: 'Pick a defined volume subdomain.'
            });
        }
        if (entry.speciesId !== undefined && !speciesIds.has(entry.speciesId)) {
            issues.push({
                severity: 'error',
                category: 'initialConditions',
                code: 'unknown-species',
                message: `Initial condition ${entryPath} references unknown species ${entry.speciesId}.`,
                path: `${entryPath}.speciesId`,
                suggestion: 'Pick a defined species.'
            });
        }
        const value = valueField(entry, 'value');
        if (value !== undefined) {
            if (entry.kind === 'temperature') {
                validateGenericValue(
                    value,
                    `${entryPath}.value`,
                    'initialConditions',
                    ['x'],
                    'invalid-initial-temperature-callable',
                    issues
                );
            } else {
                validateGenericValue(
                    value,
                    `${entryPath}.value`,
                    'initialConditions',
                    ['x', 't', 'T'],
                    'invalid-initial-concentration-value',
                    issues
                );
            }
        }
        const dependent = valueField(entry, 'speciesDependentValue', 'species_dependent_value') as Record<string, unknown> | undefined;
        if (dependent !== undefined && isRecordValue(dependent)) {
            for (const [key, dependentValue] of Object.entries(dependent)) {
                validateGenericValue(
                    dependentValue,
                    `${entryPath}.speciesDependentValue.${key}`,
                    'initialConditions',
                    ['x', 't', 'T'],
                    'invalid-initial-concentration-value',
                    issues
                );
            }
        } else if (dependent !== undefined) {
            issues.push({
                severity: 'error',
                category: 'initialConditions',
                code: 'invalid-species-dependent-value',
                message: `Initial condition ${entryPath} has an invalid species-dependent value.`,
                path: `${entryPath}.speciesDependentValue`,
                suggestion: 'Map callable argument names to values.'
            });
        }
    }
}

/** Validate one time-only callable value. */
function validateTCallableValue(value: FestimBCValue | undefined, path: string, issues: FestimValidationIssue[]): void {
    if (value === undefined) {
        return;
    }
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) {
            issues.push({
                severity: 'error',
                category: 'boundaryConditions',
                code: 'invalid-bc-value',
                message: `Boundary condition ${path} has a non-finite constant value.`,
                path,
                suggestion: 'Use a finite constant value.'
            });
        }
        return;
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        issues.push({
            severity: 'error',
            category: 'boundaryConditions',
            code: 'unsupported-callable',
            message: `Boundary condition ${path} has an unsupported value.`,
            path,
            suggestion: 'Use a constant or a time-only callable.'
        });
        return;
    }
    if (isCallableValue(value)) {
        if (!callableExprOk(value)) {
            issues.push({
                severity: 'error',
                category: 'boundaryConditions',
                code: 'unsupported-callable',
                message: `Boundary condition ${path} has an empty callable expression.`,
                path,
                suggestion: 'Provide a non-empty callable expression.'
            });
            return;
        }
        if (!argsWithin(value, ['x', 't', 'T'])) {
            issues.push({
                severity: 'error',
                category: 'boundaryConditions',
                code: 'unsupported-callable',
                message: `Boundary condition ${path} uses unsupported callable arguments.`,
                path,
                suggestion: 'Use only x, t, and T arguments.'
            });
        }
        const callableExpr = (value as FestimCallableValue).expr;
        if (/heaviside/i.test(callableExpr)) {
            issues.push({
                severity: 'error',
                category: 'boundaryConditions',
                code: 'unsupported-callable',
                message: `Boundary condition ${path} uses a Heaviside step; it is not yet supported.`,
                path,
                suggestion: 'Use a supported callable expression.'
            });
        }
        return;
    }
    if (!isTCallableValue(value)) {
        issues.push({
            severity: 'error',
            category: 'boundaryConditions',
            code: 'unsupported-callable',
            message: `Boundary condition ${path} has an unsupported callable; only time-only callables are supported.`,
            path,
            suggestion: 'Use a time-only callable without spatial or temperature variables.'
        });
        return;
    }
    const expr = value.expr;
    if (typeof expr !== 'string' || expr.trim().length === 0) {
        issues.push({
            severity: 'error',
            category: 'boundaryConditions',
            code: 'unsupported-callable',
            message: `Boundary condition ${path} has an empty time-only expression.`,
            path,
            suggestion: 'Provide a non-empty time-only expression.'
        });
        return;
    }
    if (containsSpatialOrThermalVariable(expr)) {
        issues.push({
            severity: 'error',
            category: 'boundaryConditions',
            code: 't-callable-spatial',
            message: `Boundary condition ${path} uses x or T in a time-only callable.`,
            path,
            suggestion: 'Use a time-only expression without x or T.'
        });
    }
    if (/heaviside/i.test(expr)) {
        issues.push({
            severity: 'error',
            category: 'boundaryConditions',
            code: 'unsupported-callable',
            message: `Boundary condition ${path} uses a Heaviside step; it is not yet supported.`,
            path,
            suggestion: 'Use a supported time-only expression.'
        });
    }
}

/** Validate boundary conditions. */
function validateBoundaryConditionEntries(state: FestimState, issues: FestimValidationIssue[]): void {
    if (!Array.isArray(state.boundaryConditions)) {
        return;
    }
    const { surfaceIds, speciesIds } = idSets(state);
    const supportedKinds = new Set<string>([
        'fixed-concentration',
        'fixed-temperature',
        'particle-flux',
        'heat-flux',
        'henry',
        'sievert',
        'outflow',
        'surface-reaction'
    ]);
    for (const bc of state.boundaryConditions) {
        const bcPath = `boundaryConditions.${bc.id ?? '?'}`;
        if (!supportedKinds.has(bc.kind)) {
            issues.push({
                severity: 'error',
                category: 'boundaryConditions',
                code: 'unsupported-bc-kind',
                message: `Boundary condition ${bcPath} uses kind '${bc.kind}'.`,
                path: bcPath,
                suggestion: 'Use a supported boundary-condition kind.'
            });
            continue;
        }
        const surfaceId = bc.surfaceId ?? bc.subdomainId;
        if (bc.speciesId !== undefined) {
            if (!Number.isInteger(bc.speciesId) || !speciesIds.has(bc.speciesId)) {
                issues.push({
                    severity: 'error',
                    category: 'boundaryConditions',
                    code: 'unknown-species',
                    message: `Boundary condition ${bcPath} references unknown species ${bc.speciesId}.`,
                    path: `${bcPath}.speciesId`,
                    suggestion: 'Pick a defined species.'
                });
            }
        }
        if (surfaceId !== undefined) {
            if (!Number.isInteger(surfaceId) || !surfaceIds.has(surfaceId)) {
                issues.push({
                    severity: 'error',
                    category: 'boundaryConditions',
                    code: 'unknown-surface',
                    message: `Boundary condition ${bcPath} references unknown surface ${surfaceId}.`,
                    path: `${bcPath}.surfaceId`,
                    suggestion: 'Pick a defined surface subdomain.'
                });
            }
        }
        if (bc.enforceWeakly === true && (bc.penalty === undefined || !isFiniteNumber(bc.penalty) || (bc.penalty as number) <= 0)) {
            issues.push({
                severity: 'error',
                category: 'boundaryConditions',
                code: 'missing-penalty',
                message: `Boundary condition ${bcPath} uses weak enforcement without a penalty.`,
                path: `${bcPath}.penalty`,
                suggestion: 'Provide a dimensionless penalty around 10-100.'
            });
        }
        if (bc.penalty !== undefined && (!isFiniteNumber(bc.penalty) || (bc.penalty as number) <= 0)) {
            issues.push({
                severity: 'error',
                category: 'boundaryConditions',
                code: 'invalid-penalty',
                message: `Boundary condition ${bcPath} has an invalid penalty.`,
                path: `${bcPath}.penalty`,
                suggestion: 'Use a positive dimensionless penalty.'
            });
        }
        const reactantIds = bc.reactantIds ?? bc.speciesIds;
        if (bc.kind === 'surface-reaction' && Array.isArray(reactantIds)) {
            for (const reactantId of reactantIds) {
                if (!Number.isInteger(reactantId) || !speciesIds.has(reactantId)) {
                    issues.push({
                        severity: 'error',
                        category: 'boundaryConditions',
                        code: 'unknown-species',
                        message: `Boundary condition ${bcPath} references unknown reactant species ${reactantId}.`,
                        path: `${bcPath}.reactantIds`,
                        suggestion: 'Pick defined species.'
                    });
                }
            }
        }
        if (bc.kind === 'fixed-concentration' || bc.kind === 'particle-flux') {
            validateTCallableValue(bc.value, `${bcPath}.value`, issues);
        }
        if (bc.kind === 'fixed-temperature') {
            if (bc.value !== undefined) {
                validateTCallableValue(bc.value, `${bcPath}.value`, issues);
                if (isCallableValue(bc.value) && !argsWithin(bc.value, ['x', 't'])) {
                    issues.push({
                        severity: 'error',
                        category: 'boundaryConditions',
                        code: 'invalid-fixed-temperature-callable',
                        message: `Boundary condition ${bcPath} uses T in a fixed-temperature callable.`,
                        path: `${bcPath}.value`,
                        suggestion: 'Use a callable over x and t only.'
                    });
                }
            }
        }
        if (bc.kind === 'heat-flux') {
            validateTCallableValue(bc.value, `${bcPath}.value`, issues);
        }
        if (bc.kind === 'henry') {
            if (bc.h0 !== undefined && (!isFiniteNumber(bc.h0) || (bc.h0 as number) <= 0)) {
                issues.push({
                    severity: 'error',
                    category: 'boundaryConditions',
                    code: 'invalid-h0',
                    message: `Boundary condition ${bcPath} has an invalid H_0.`,
                    path: `${bcPath}.h0`,
                    suggestion: 'Use a positive H_0 in m^-3/Pa.'
                });
            }
            if (bc.eH !== undefined && (!isFiniteNumber(bc.eH) || (bc.eH as number) < 0)) {
                issues.push({
                    severity: 'error',
                    category: 'boundaryConditions',
                    code: 'invalid-eh',
                    message: `Boundary condition ${bcPath} has an invalid E_H.`,
                    path: `${bcPath}.eH`,
                    suggestion: 'Use a non-negative E_H in eV.'
                });
            }
            validatePressureValue(
                valueField(bc, 'pressure'),
                `${bcPath}.pressure`,
                'boundaryConditions',
                bc.enforceWeakly,
                bc.penalty,
                issues,
                state
            );
        }
        if (bc.kind === 'sievert') {
            if (bc.s0 !== undefined && (!isFiniteNumber(bc.s0) || (bc.s0 as number) <= 0)) {
                issues.push({
                    severity: 'error',
                    category: 'boundaryConditions',
                    code: 'invalid-s0',
                    message: `Boundary condition ${bcPath} has an invalid S_0.`,
                    path: `${bcPath}.s0`,
                    suggestion: 'Use a positive S_0 in m^-3 Pa^-0.5.'
                });
            }
            if (bc.eS !== undefined && (!isFiniteNumber(bc.eS) || (bc.eS as number) < 0)) {
                issues.push({
                    severity: 'error',
                    category: 'boundaryConditions',
                    code: 'invalid-es',
                    message: `Boundary condition ${bcPath} has an invalid E_S.`,
                    path: `${bcPath}.eS`,
                    suggestion: 'Use a non-negative E_S in eV.'
                });
            }
            validatePressureValue(
                valueField(bc, 'pressure'),
                `${bcPath}.pressure`,
                'boundaryConditions',
                bc.enforceWeakly,
                bc.penalty,
                issues,
                state
            );
        }
        if (bc.kind === 'surface-reaction') {
            const gasPressure = valueField(bc, 'gasPressure', 'gas_pressure');
            if (gasPressure !== undefined) {
                if (isGasSpeciesPressure(gasPressure)) {
                    if (!isKnownGasSpeciesRef(state, gasPressure)) {
                        issues.push({
                            severity: 'error',
                            category: 'boundaryConditions',
                            code: 'unknown-gas-species',
                            message: `Boundary condition ${bcPath} is coupled to a gas species that does not belong to any enclosure of the model.`,
                            path: `${bcPath}.gasPressure`,
                            suggestion: 'Define the gas species in an enclosure and reference it by id or name.'
                        });
                    }
                } else if (typeof gasPressure === 'number') {
                    if (!Number.isFinite(gasPressure) || gasPressure < 0) {
                        issues.push({
                            severity: 'error',
                            category: 'boundaryConditions',
                            code: 'invalid-pressure',
                            message: `Boundary condition ${bcPath} has an invalid gas pressure.`,
                            path: `${bcPath}.gasPressure`,
                            suggestion: 'Use a non-negative pressure in Pa.'
                        });
                    }
                } else if (isTCallableValue(gasPressure) || isCallableValue(gasPressure)) {
                    if (!callableExprOk(gasPressure)) {
                        issues.push({
                            severity: 'error',
                            category: 'boundaryConditions',
                            code: 'unsupported-gas-pressure-callable',
                            message: `Boundary condition ${bcPath} has an empty gas-pressure expression.`,
                            path: `${bcPath}.gasPressure`,
                            suggestion: 'Provide a non-empty time-only expression.'
                        });
                    } else if (!argsWithin(gasPressure, ['t'])) {
                        issues.push({
                            severity: 'error',
                            category: 'boundaryConditions',
                            code: 'unsupported-gas-pressure-callable',
                            message: `Boundary condition ${bcPath} uses x or T in a surface gas pressure.`,
                            path: `${bcPath}.gasPressure`,
                            suggestion: 'Use a constant or time-only callable pressure.'
                        });
                    }
                } else {
                    issues.push({
                        severity: 'error',
                        category: 'boundaryConditions',
                        code: 'unsupported-gas-pressure-callable',
                        message: `Boundary condition ${bcPath} has an unsupported gas pressure.`,
                        path: `${bcPath}.gasPressure`,
                        suggestion: 'Use a constant or time-only callable pressure.'
                    });
                }
            }
            const kR0 = numericField(bc, 'kR0', 'k_r0', 'kr0');
            const eKr = numericField(bc, 'eKr', 'eKR', 'e_kr', 'ekr', 'E_kr');
            const kD0 = numericField(bc, 'kD0', 'k_d0', 'kd0');
            const eKd = numericField(bc, 'eKd', 'eKD', 'e_kd', 'ekd', 'E_kd');
            if (kR0 !== undefined && kR0 <= 0) {
                issues.push({
                    severity: 'error',
                    category: 'boundaryConditions',
                    code: 'invalid-kr0',
                    message: `Boundary condition ${bcPath} has an invalid k_r0.`,
                    path: `${bcPath}.kR0`,
                    suggestion: 'Use a positive adsorption pre-exponential.'
                });
            }
            if (eKr !== undefined && eKr < 0) {
                issues.push({
                    severity: 'error',
                    category: 'boundaryConditions',
                    code: 'invalid-ekr',
                    message: `Boundary condition ${bcPath} has an invalid E_kr.`,
                    path: `${bcPath}.eKr`,
                    suggestion: 'Use a non-negative adsorption activation energy.'
                });
            }
            if (kD0 !== undefined && kD0 <= 0) {
                issues.push({
                    severity: 'error',
                    category: 'boundaryConditions',
                    code: 'invalid-kd0',
                    message: `Boundary condition ${bcPath} has an invalid k_d0.`,
                    path: `${bcPath}.kD0`,
                    suggestion: 'Use a positive desorption pre-exponential.'
                });
            }
            if (eKd !== undefined && eKd < 0) {
                issues.push({
                    severity: 'error',
                    category: 'boundaryConditions',
                    code: 'invalid-ekd',
                    message: `Boundary condition ${bcPath} has an invalid E_kd.`,
                    path: `${bcPath}.eKd`,
                    suggestion: 'Use a non-negative desorption activation energy.'
                });
            }
        }
    }
}

/** Validate temperature definitions (constant, `x`+`t` callable, conditional, checkpoint, heat handoff). */
function validateTemperatureEntries(state: FestimState, issues: FestimValidationIssue[]): void {
    if (!Array.isArray(state.temperature)) {
        return;
    }
    const supportedKinds = new Set<string>(['constant', 'xt', 'conditional', 'expression', 'checkpoint', 'heat-handoff']);
    for (const temperature of state.temperature) {
        const temperaturePath = `temperature.${temperature.id ?? '?'}`;
        if (!supportedKinds.has(temperature.kind)) {
            issues.push({
                severity: 'error',
                category: 'temperature',
                code: 'unsupported-temperature-kind',
                message: `Temperature ${temperaturePath} uses kind '${temperature.kind}'.`,
                path: temperaturePath,
                suggestion: 'Use a constant, x+t, conditional, expression, checkpoint, or heat-handoff temperature.'
            });
            continue;
        }
        if (temperature.kind === 'constant') {
            if (temperature.value !== undefined && (!isFiniteNumber(temperature.value) || (temperature.value as number) <= 0)) {
                issues.push({
                    severity: 'error',
                    category: 'temperature',
                    code: 'invalid-temperature',
                    message: `Temperature ${temperaturePath} has an invalid value.`,
                    path: `${temperaturePath}.value`,
                    suggestion: 'Use a positive temperature in K.'
                });
            }
            continue;
        }
        if (temperature.kind === 'checkpoint') {
            if (typeof temperature.file !== 'string' || temperature.file.trim().length === 0) {
                issues.push({
                    severity: 'error',
                    category: 'temperature',
                    code: 'missing-checkpoint-file',
                    message: `Temperature ${temperaturePath} is missing a checkpoint file.`,
                    path: `${temperaturePath}.file`,
                    suggestion: 'Pick a checkpoint file to import.'
                });
            }
            continue;
        }
        if (temperature.kind === 'heat-handoff') {
            if (Array.isArray(state.heatProblem) && state.heatProblem.length > 0) {
                continue;
            }
            if (Array.isArray(state.coupledProblem) && state.coupledProblem.length > 0) {
                continue;
            }
            issues.push({
                severity: 'error',
                category: 'temperature',
                code: 'missing-heat-problem',
                message: `Temperature ${temperaturePath} hands off to a heat problem that is not defined.`,
                path: temperaturePath,
                suggestion: 'Define a heat problem to hand off from.'
            });
            continue;
        }
        const expr = temperature.expr ?? valueField(temperature, 'expression', 'expr');
        if (typeof expr !== 'string' || expr.trim().length === 0) {
            issues.push({
                severity: 'error',
                category: 'temperature',
                code: 'missing-temperature-expression',
                message: `Temperature ${temperaturePath} is missing a callable expression.`,
                path: `${temperaturePath}.expr`,
                suggestion: 'Provide a callable expression over x and t.'
            });
            continue;
        }
        if (temperature.kind === 'conditional' && !expr.includes('conditional')) {
            issues.push({
                severity: 'warning',
                category: 'temperature',
                code: 'conditional-without-ufl',
                message: `Temperature ${temperaturePath} uses the conditional preset without ufl.conditional.`,
                path: `${temperaturePath}.expr`,
                suggestion: 'Use ufl.conditional for spatial steps.'
            });
        }
        if (Array.isArray(temperature.args)) {
            for (const arg of temperature.args) {
                if (arg !== 'x' && arg !== 't') {
                    issues.push({
                        severity: 'error',
                        category: 'temperature',
                        code: 'invalid-temperature-callable',
                        message: `Temperature ${temperaturePath} uses unsupported callable argument '${arg}'.`,
                        path: `${temperaturePath}.args`,
                        suggestion: 'Use x and t arguments only.'
                    });
                }
            }
        }
    }
}

/** Normalize an export kind for tolerant comparison (`TotalVolume` and `total-volume` match). */
function normalizeExportKind(kind: string): string {
    return kind.toLowerCase().replace(/[-_\s]/g, '');
}

/** Validate export definitions (volume, surface, custom, field, profile, gas-pressure stub). */
function validateExportEntries(state: FestimState, issues: FestimValidationIssue[]): void {
    if (!Array.isArray(state.exports)) {
        return;
    }
    const { volumeIds, surfaceIds, speciesIds } = idSets(state);
    const speciesNames = new Set<string>();
    if (Array.isArray(state.species)) {
        for (const entry of state.species) {
            if (typeof entry.name === 'string' && entry.name.trim().length > 0) {
                speciesNames.add(entry.name);
            }
        }
    }
    const reactionIds = new Set<number>();
    if (Array.isArray(state.reactions)) {
        for (const entry of state.reactions) {
            if (Number.isInteger(entry.id)) {
                reactionIds.add(entry.id);
            }
        }
    }
    const supported = new Set<string>([
        'totalvolume',
        'averagevolume',
        'maximumvolume',
        'minimumvolume',
        'surfaceflux',
        'totalsurface',
        'averagesurface',
        'maximumsurface',
        'minimumsurface',
        'customquantity',
        'customfieldexport',
        'reactionrateexport',
        'gaspressure',
        'profile1d',
        'speciesexport',
        'temperatureexport'
    ]);
    const fieldFormats = new Set<string>(['vtx', 'vtkhdf', 'xdmf', 'checkpoint']);
    const derivedKinds = new Set<string>([
        'totalvolume',
        'averagevolume',
        'maximumvolume',
        'minimumvolume',
        'totalsurface',
        'averagesurface',
        'maximumsurface',
        'minimumsurface',
        'surfaceflux',
        'customquantity',
        'gaspressure'
    ]);
    const mesh = Array.isArray(state.mesh) ? state.mesh[0] : undefined;
    const coordinateSystem = mesh?.coordinateSystem ?? 'cartesian';
    for (const exp of state.exports) {
        const exportPath = `exports.${exp.id ?? '?'}`;
        const normalized = normalizeExportKind(exp.kind);
        if (!supported.has(normalized)) {
            issues.push({
                severity: 'error',
                category: 'exports',
                code: 'unsupported-export-kind',
                message: `Export ${exportPath} uses kind '${exp.kind}'.`,
                path: exportPath,
                suggestion: 'Use a supported export kind.'
            });
            continue;
        }
        if (coordinateSystem !== 'cartesian' && derivedKinds.has(normalized) && normalized !== 'surfaceflux') {
            issues.push({
                severity: 'error',
                category: 'exports',
                code: 'exports.non-cartesian-derived',
                message: `Export ${exportPath} is a derived quantity, which FESTIM does not implement on ${coordinateSystem} meshes. SurfaceFlux is the only derived export allowed outside Cartesian.`,
                path: exportPath,
                suggestion: 'Use SurfaceFlux, a Profile1D/SpeciesExport/TemperatureExport field file, or a Cartesian mesh.'
            });
        }
        if (normalized === 'gaspressure') {
            const enclosures = state.enclosures ?? [];
            if (enclosures.length === 0 || readProblemKind(state) !== 'discontinuous') {
                issues.push({
                    severity: 'error',
                    category: 'exports',
                    code: 'unsupported-gas-pressure-export',
                    message: `Export ${exportPath} is GasPressure; gas pressures require an enclosure and the discontinuous problem family.`,
                    path: exportPath,
                    suggestion: 'Add a gas enclosure and switch the problem family to discontinuous.'
                });
                continue;
            }
            const gasNames = new Set<string>();
            const gasIds = new Set<number>();
            for (const enclosure of enclosures) {
                for (const species of resolveEnclosureSpecies(state, enclosure)) {
                    gasNames.add(species.name);
                    gasIds.add(species.id);
                }
            }
            const fieldRef = valueField(exp, 'field', 'speciesId', 'species', 'gasSpecies');
            let fieldName: string | undefined;
            let fieldKnown = fieldRef === undefined;
            if (typeof fieldRef === 'string' && fieldRef.trim().length > 0) {
                fieldName = fieldRef.trim();
                fieldKnown = gasNames.has(fieldName) || (/^\d+$/.test(fieldName) && gasIds.has(Number(fieldName)));
            } else if (isRecordValue(fieldRef)) {
                const record = fieldRef as Record<string, unknown>;
                const rawId = record['speciesId'] ?? record['species_id'] ?? record['id'];
                const rawName = record['name'] ?? record['gasSpecies'];
                if (typeof rawName === 'string' && rawName.trim().length > 0) {
                    fieldName = rawName.trim();
                }
                fieldKnown =
                    (typeof rawId === 'number' && Number.isInteger(rawId) && gasIds.has(rawId)) ||
                    (fieldName !== undefined && gasNames.has(fieldName));
            } else if (typeof fieldRef === 'number' && Number.isInteger(fieldRef)) {
                fieldName = String(fieldRef);
                fieldKnown = gasIds.has(fieldRef);
            }
            if ((gasNames.size > 0 || gasIds.size > 0) && !fieldKnown && fieldName !== 'gas species') {
                issues.push({
                    severity: 'error',
                    category: 'exports',
                    code: 'exports.gas-pressure-field',
                    message: `GasPressure field '${fieldName ?? ''}' is not a GasSpecies of any enclosure.`,
                    path: exportPath,
                    suggestion: 'Name a GasSpecies defined in an enclosure.'
                });
            }
            if (typeof exp.filename === 'string' && exp.filename.length > 0 && !/\.(csv|txt)$/i.test(exp.filename)) {
                issues.push({
                    severity: 'error',
                    category: 'exports',
                    code: 'exports.gas-pressure-filename',
                    message: `GasPressure filename must end .csv or .txt (${exportPath}).`,
                    path: `${exportPath}.filename`,
                    suggestion: 'Give the GasPressure export a .csv or .txt filename.'
                });
            }
            continue;
        }
        const rawTimes = (exp as unknown as Record<string, unknown>)['times'];
        let exportTimes: number[] = [];
        if (rawTimes !== undefined) {
            if (!Array.isArray(rawTimes) || rawTimes.some((time) => typeof time !== 'number' || !Number.isFinite(time) || time <= 0)) {
                issues.push({
                    severity: 'error',
                    category: 'exports',
                    code: 'exports.invalid-times',
                    message: `Export ${exportPath} has an invalid export-time list.`,
                    path: `${exportPath}.times`,
                    suggestion: 'Use finite positive times in seconds (comma-separated in the editor); empty means every step.'
                });
            } else {
                exportTimes = rawTimes as number[];
                const normalizedTimes = normalizeFestimExportTimes(exportTimes);
                if (normalizedTimes.length !== exportTimes.length || normalizedTimes.some((time, index) => time !== exportTimes[index])) {
                    issues.push({
                        severity: 'warning',
                        category: 'exports',
                        code: 'exports.unsorted-times',
                        message: `Export ${exportPath} stores unsorted or duplicate export times.`,
                        path: `${exportPath}.times`,
                        suggestion: 'The editor sorts and dedupes times automatically; save the case again to normalize them.'
                    });
                }
                const settings = state.settings;
                const nearDuplicates = nearDuplicateFestimExportTimes(
                    exportTimes,
                    settings?.exportTimeAtol ?? 0,
                    settings?.exportTimeRtol ?? 1e-5
                );
                if (nearDuplicates.length > 0) {
                    const [first, second] = nearDuplicates[0];
                    issues.push({
                        severity: 'warning',
                        category: 'exports',
                        code: 'exports.near-duplicate-times',
                        message: `Export ${exportPath} has times ${first} and ${second} within the export-time tolerance; FESTIM matches them to the same step.`,
                        path: `${exportPath}.times`,
                        suggestion: 'Keep distinct times separated by more than exportTimeAtol + exportTimeRtol*|t|.'
                    });
                }
            }
        }
        if (
            normalized === 'customfieldexport' &&
            state.problemKind === 'discontinuous' &&
            (exp.subdomainId !== undefined || exp.volumeId !== undefined || exp.surfaceId !== undefined)
        ) {
            if (exportTimes.length > 0) {
                issues.push({
                    severity: 'warning',
                    category: 'exports',
                    code: 'exports.mixed-domain-times',
                    message: `Export ${exportPath} sets times on a mixed-domain CustomFieldExport. FESTIM evaluates mixed-domain custom fields on a submesh, where a time-dependent expression is unsupported (dolfinx#3207); times only select write steps.`,
                    path: `${exportPath}.times`,
                    suggestion:
                        'Keep the custom-field expression independent of t; times cannot add time dependence to a mixed-domain field.'
                });
            }
            const expression = exp.expression;
            if (typeof expression === 'string' && /\bt\b/.test(expression)) {
                issues.push({
                    severity: 'error',
                    category: 'exports',
                    code: 'exports.mixed-domain-time-expression',
                    message: `Export ${exportPath} uses t in a mixed-domain CustomFieldExport. FESTIM cannot evaluate a time-dependent expression on a submesh (dolfinx#3207).`,
                    path: `${exportPath}.expression`,
                    suggestion: 'Remove t from the expression, or export a species/temperature field instead.'
                });
            }
        }
        if (exp.speciesId !== undefined) {
            if (!Number.isInteger(exp.speciesId) || !speciesIds.has(exp.speciesId)) {
                issues.push({
                    severity: 'error',
                    category: 'exports',
                    code: 'unknown-species',
                    message: `Export ${exportPath} references unknown species ${exp.speciesId}.`,
                    path: `${exportPath}.speciesId`,
                    suggestion: 'Pick a defined species.'
                });
            }
        }
        if (Array.isArray(exp.speciesIds)) {
            for (const speciesId of exp.speciesIds) {
                if (!Number.isInteger(speciesId) || !speciesIds.has(speciesId)) {
                    issues.push({
                        severity: 'error',
                        category: 'exports',
                        code: 'unknown-species',
                        message: `Export ${exportPath} references unknown species ${speciesId}.`,
                        path: `${exportPath}.speciesIds`,
                        suggestion: 'Pick defined species.'
                    });
                }
            }
        }
        const volumeId = numericField(exp, 'volumeId', 'volume_id');
        if (volumeId !== undefined && !volumeIds.has(volumeId)) {
            issues.push({
                severity: 'error',
                category: 'exports',
                code: 'unknown-volume',
                message: `Export ${exportPath} references unknown volume ${volumeId}.`,
                path: `${exportPath}.volumeId`,
                suggestion: 'Pick a defined volume subdomain.'
            });
        }
        const surfaceId = numericField(exp, 'surfaceId', 'surface_id');
        if (surfaceId !== undefined && !surfaceIds.has(surfaceId)) {
            issues.push({
                severity: 'error',
                category: 'exports',
                code: 'unknown-surface',
                message: `Export ${exportPath} references unknown surface ${surfaceId}.`,
                path: `${exportPath}.surfaceId`,
                suggestion: 'Pick a defined surface subdomain.'
            });
        }
        if (exp.reactionId !== undefined && !reactionIds.has(exp.reactionId)) {
            issues.push({
                severity: 'error',
                category: 'exports',
                code: 'unknown-reaction',
                message: `Export ${exportPath} references unknown reaction ${exp.reactionId}.`,
                path: `${exportPath}.reactionId`,
                suggestion: 'Pick a defined reaction.'
            });
        }
        if (
            normalized === 'reactionrateexport' &&
            exp.direction !== undefined &&
            exp.direction !== 'both' &&
            exp.direction !== 'forward' &&
            exp.direction !== 'backward'
        ) {
            issues.push({
                severity: 'error',
                category: 'exports',
                code: 'invalid-reaction-direction',
                message: `Export ${exportPath} uses direction '${exp.direction}'.`,
                path: `${exportPath}.direction`,
                suggestion: 'Use both, forward, or backward.'
            });
        }
        if (normalized === 'customquantity' && Array.isArray(exp.customArgs)) {
            const allowed = new Set<string>(['n', 'T', 'D', 'x', 't']);
            for (const name of speciesNames) {
                allowed.add(name);
                allowed.add(`D_${name}`);
            }
            for (const arg of exp.customArgs) {
                if (!allowed.has(arg)) {
                    issues.push({
                        severity: 'error',
                        category: 'exports',
                        code: 'invalid-custom-quantity-arg',
                        message: `Export ${exportPath} uses unsupported CustomQuantity argument '${arg}'.`,
                        path: `${exportPath}.customArgs`,
                        suggestion: 'Use species names, n, T, D, D_<species>, x, or t.'
                    });
                }
            }
        }
        if ((normalized === 'customquantity' || normalized === 'customfieldexport') && exp.expression !== undefined) {
            if (typeof exp.expression !== 'string' || exp.expression.trim().length === 0) {
                issues.push({
                    severity: 'error',
                    category: 'exports',
                    code: 'invalid-custom-expression',
                    message: `Export ${exportPath} has an empty custom expression.`,
                    path: `${exportPath}.expression`,
                    suggestion: 'Provide a non-empty custom expression.'
                });
            }
        }
        if (
            exp.format !== undefined &&
            (normalized === 'speciesexport' || normalized === 'temperatureexport' || normalized === 'customfieldexport')
        ) {
            if (!fieldFormats.has(exp.format.toLowerCase())) {
                issues.push({
                    severity: 'error',
                    category: 'exports',
                    code: 'unsupported-export-format',
                    message: `Export ${exportPath} uses format '${exp.format}'.`,
                    path: `${exportPath}.format`,
                    suggestion: 'Use vtx, vtkhdf, xdmf, or checkpoint.'
                });
            }
        }
    }
}

/** Validate heat and coupled problem definitions (thermal requirements, degree-1 read-only, equal final times, heat-type guards). */
function validateHeatAndCoupledEntries(state: FestimState, issues: FestimValidationIssue[]): void {
    const hasHeat = Array.isArray(state.heatProblem) && state.heatProblem.length > 0;
    const hasCoupled = Array.isArray(state.coupledProblem) && state.coupledProblem.length > 0;
    if (hasHeat || hasCoupled) {
        const transientHeat = hasCoupled
            ? (state.coupledProblem[0].heatSettings?.transient ?? state.coupledProblem[0].heatStepsize !== undefined)
            : (state.heatProblem[0].settings?.transient ?? state.heatProblem[0].transient ?? state.settings.transient);
        const { volumeIds } = idSets(state);
        const materialById = new Map<number, FestimMaterial>();
        if (Array.isArray(state.materials)) {
            for (const material of state.materials) {
                if (Number.isInteger(material.id)) {
                    materialById.set(material.id, material);
                }
            }
        }
        const referencedMaterials = new Set<FestimMaterial>();
        if (Array.isArray(state.subdomains)) {
            for (const subdomain of state.subdomains) {
                if (subdomain.kind === 'volume' && subdomain.materialId !== undefined) {
                    const material = materialById.get(subdomain.materialId);
                    if (material !== undefined) {
                        referencedMaterials.add(material);
                    }
                }
            }
        }
        if (referencedMaterials.size === 0 && Array.isArray(state.materials)) {
            for (const material of state.materials) {
                referencedMaterials.add(material);
            }
        }
        for (const material of referencedMaterials) {
            if (material.thermalConductivity === undefined) {
                issues.push({
                    severity: 'error',
                    category: hasCoupled ? 'coupledProblem' : 'heatProblem',
                    code: 'missing-thermal-conductivity',
                    message: `Material ${material.id} needs thermalConductivity for a heat problem.`,
                    path: `materials.${material.id}.thermalConductivity`,
                    suggestion: 'Provide the thermal conductivity in W/m/K.'
                });
            }
            if (transientHeat && (material.density === undefined || material.heatCapacity === undefined)) {
                issues.push({
                    severity: 'error',
                    category: hasCoupled ? 'coupledProblem' : 'heatProblem',
                    code: 'missing-thermal-properties',
                    message: `Material ${material.id} needs density and heatCapacity for a transient heat problem.`,
                    path: `materials.${material.id}`,
                    suggestion: 'Provide density (kg/m^3) and heat capacity (J/kg/K).'
                });
            }
        }
        if (Array.isArray(state.initialConditions)) {
            const temperatureIcs = state.initialConditions.filter((entry) => entry.kind === 'temperature');
            if (temperatureIcs.length > 1) {
                issues.push({
                    severity: 'error',
                    category: hasCoupled ? 'coupledProblem' : 'heatProblem',
                    code: 'multiple-initial-temperatures',
                    message: 'A heat problem accepts a single InitialTemperature.',
                    path: 'initialConditions',
                    suggestion: 'Keep one temperature initial condition.'
                });
            }
        }
        for (const bc of state.boundaryConditions ?? []) {
            if (bc.kind === 'fixed-temperature' || bc.kind === 'heat-flux') {
                continue;
            }
            if (hasHeat && !hasCoupled && bc.kind === 'fixed-concentration') {
                continue;
            }
            void volumeIds;
        }
    }
    for (const heat of state.heatProblem ?? []) {
        const degree = heat.settings?.elementDegree ?? numericField(heat, 'elementDegree', 'element_degree');
        if (degree !== undefined && degree !== 1) {
            issues.push({
                severity: 'error',
                category: 'heatProblem',
                code: 'invalid-heat-element-degree',
                message: `Heat problem ${heat.id} uses element degree ${degree}; the heat problem is hard-coded to degree 1.`,
                path: `heatProblem.${heat.id}.elementDegree`,
                suggestion: 'Use element degree 1 for the heat problem.'
            });
        }
    }
    for (const coupled of state.coupledProblem ?? []) {
        const coupledPath = `coupledProblem.${coupled.id ?? '?'}`;
        const heatFinalTime = numericField(coupled, 'heatFinalTime', 'heat_final_time');
        const hydrogenFinalTime = numericField(coupled, 'hydrogenFinalTime', 'hydrogen_final_time', 'hydrogenFinalTime');
        const commonFinalTime = numericField(coupled, 'finalTime', 'final_time');
        if (heatFinalTime !== undefined && hydrogenFinalTime !== undefined && !numbersClose(heatFinalTime, hydrogenFinalTime)) {
            issues.push({
                severity: 'error',
                category: 'coupledProblem',
                code: 'mismatched-final-time',
                message: `Coupled problem ${coupledPath} has unequal heat and hydrogen final times.`,
                path: coupledPath,
                suggestion: 'Use the same final time for both problems.'
            });
        }
        if (commonFinalTime !== undefined) {
            if (
                (heatFinalTime !== undefined && !numbersClose(commonFinalTime, heatFinalTime)) ||
                (hydrogenFinalTime !== undefined && !numbersClose(commonFinalTime, hydrogenFinalTime))
            ) {
                issues.push({
                    severity: 'error',
                    category: 'coupledProblem',
                    code: 'mismatched-final-time',
                    message: `Coupled problem ${coupledPath} final time does not match a sub-problem final time.`,
                    path: coupledPath,
                    suggestion: 'Use the same final time for both problems.'
                });
            }
        }
        const heatSettingsFinal =
            coupled.heatSettings?.finalTime ??
            numericField(coupled.heatSettings as unknown, 'finalTime') ??
            heatFinalTime ??
            commonFinalTime;
        const hydrogenSettingsFinal = coupled.hydrogenSettings?.finalTime ?? hydrogenFinalTime ?? commonFinalTime;
        if (
            heatSettingsFinal !== undefined &&
            hydrogenSettingsFinal !== undefined &&
            !numbersClose(heatSettingsFinal, hydrogenSettingsFinal)
        ) {
            issues.push({
                severity: 'error',
                category: 'coupledProblem',
                code: 'mismatched-final-time',
                message: `Coupled problem ${coupledPath} has unequal heat and hydrogen final times.`,
                path: coupledPath,
                suggestion: 'Use the same final time for both problems.'
            });
        }
        if (coupled.heatSettings !== undefined && coupled.heatSettings.transient === false) {
            issues.push({
                severity: 'error',
                category: 'coupledProblem',
                code: 'coupled-requires-transient',
                message: `Coupled problem ${coupledPath} needs a transient heat problem.`,
                path: `${coupledPath}.heatSettings.transient`,
                suggestion: 'Make the heat problem transient.'
            });
        }
        if (coupled.hydrogenSettings !== undefined && coupled.hydrogenSettings.transient === false) {
            issues.push({
                severity: 'error',
                category: 'coupledProblem',
                code: 'coupled-requires-transient',
                message: `Coupled problem ${coupledPath} needs a transient hydrogen problem.`,
                path: `${coupledPath}.hydrogenSettings.transient`,
                suggestion: 'Make the hydrogen problem transient.'
            });
        }
        void hasHeat;
    }
}

/** Validate the optional CAD source hint (display only; path existence is never checked here). */
function validateCadSource(state: FestimState, issues: FestimValidationIssue[]): void {
    if (state.cadSource !== undefined && typeof state.cadSource !== 'string') {
        issues.push({
            severity: 'error',
            category: 'mesh',
            code: 'invalid-cad-source',
            message: 'cadSource must be a string when set.',
            path: 'cadSource',
            suggestion: 'Use the CAD document path from the mesh handoff, or remove the field.'
        });
    }
}

/** Validate region links (deterministic sorted-volume ids; remesh-stability audit). */
function validateRegionLinks(state: FestimState, issues: FestimValidationIssue[]): void {
    if (state.regionLinks === undefined) {
        return;
    }
    if (!Array.isArray(state.regionLinks)) {
        issues.push({
            severity: 'error',
            category: 'general',
            code: 'invalid-collection',
            message: `Section 'regionLinks' must be an array.`,
            path: 'regionLinks',
            suggestion: 'Repair the project file or reset the section.'
        });
        return;
    }
    const { volumeIds, surfaceIds } = idSets(state);
    const hasSubdomains = Array.isArray(state.subdomains) && state.subdomains.length > 0;
    const seenSelectors = new Set<string>();
    const seenIds = new Set<string>();
    let previous = '';
    let unsorted = false;
    for (let index = 0; index < state.regionLinks.length; index++) {
        const link = state.regionLinks[index];
        const linkPath = `regionLinks[${index}]`;
        if (typeof link.selector !== 'string' || link.selector.trim().length === 0) {
            issues.push({
                severity: 'error',
                category: 'mesh',
                code: 'invalid-region-link',
                message: `Region link ${linkPath} is missing a selector.`,
                path: linkPath,
                suggestion: 'Use the CAD selector or region-manifest name.'
            });
            continue;
        }
        if (!Number.isInteger(link.id) || link.id === 0) {
            issues.push({
                severity: 'error',
                category: 'mesh',
                code: 'invalid-region-link',
                message: `Region link '${link.selector}' has an invalid id.`,
                path: linkPath,
                suggestion: 'Use a non-zero subdomain id.'
            });
            continue;
        }
        const namespace = link.kind ?? 'volume';
        const idKey = `${namespace}.${link.id}`;
        if (seenSelectors.has(link.selector)) {
            issues.push({
                severity: 'error',
                category: 'mesh',
                code: 'duplicate-region-link',
                message: `Duplicate region selector '${link.selector}'.`,
                path: linkPath,
                suggestion: 'Make selectors unique.'
            });
        } else {
            seenSelectors.add(link.selector);
        }
        if (seenIds.has(idKey)) {
            issues.push({
                severity: 'error',
                category: 'mesh',
                code: 'duplicate-region-link',
                message: `Duplicate region id ${link.id} in the ${namespace} namespace.`,
                path: linkPath,
                suggestion: 'Make region ids unique within the namespace.'
            });
        } else {
            seenIds.add(idKey);
        }
        if (hasSubdomains) {
            const known = namespace === 'volume' ? volumeIds : surfaceIds;
            if (!known.has(link.id)) {
                issues.push({
                    severity: 'warning',
                    category: 'mesh',
                    code: 'unknown-region-link-id',
                    message: `Region selector '${link.selector}' points at unknown ${namespace} ${link.id}.`,
                    path: linkPath,
                    suggestion: 'Create the subdomain the selector links to.'
                });
            }
        }
        if (link.selector < previous) {
            unsorted = true;
        }
        previous = link.selector;
    }
    if (unsorted) {
        issues.push({
            severity: 'warning',
            category: 'mesh',
            code: 'unsorted-region-links',
            message: 'Region links are not in sorted selector order; a remesh assigns ids by sorted order.',
            path: 'regionLinks',
            suggestion: 'Order region links by selector so ids stay stable across remeshes.'
        });
    }
}

/** Validate one drift term (Soret / electromigration / advection / stress in divergence form). */
/**
 * Validate a static spatial velocity expression: a 2D/3D mesh, one non-empty
 * component per ambient dimension, `args` exactly `('x',)`, and no `t`
 * reference. The components are interpolated on the model mesh, so they are
 * static; time dependence stays on `callable-t`.
 */
function validateSpatialVelocityExpression(
    velocity: unknown,
    termPath: string,
    meshDimension: number | undefined,
    issues: FestimValidationIssue[]
): void {
    const record = velocity as Record<string, unknown>;
    if (meshDimension === 1) {
        issues.push({
            severity: 'error',
            category: 'driftTerms',
            code: 'unsupported-velocity-dimension',
            message: `Advection term ${termPath} uses a spatial velocity expression on a 1D mesh; 1D advection is not supported.`,
            path: `${termPath}.velocity`,
            suggestion: 'Use a 2D or 3D mesh for a spatial velocity, or a constant/callable velocity for 1D advection.'
        });
        return;
    }
    const args = record['args'];
    if (Array.isArray(args) && !(args.length === 1 && args[0] === 'x')) {
        issues.push({
            severity: 'error',
            category: 'driftTerms',
            code: 'invalid-velocity-args',
            message: `Advection term ${termPath} must set spatial velocity args to ('x',).`,
            path: `${termPath}.velocity`,
            suggestion: 'Spatial velocity components are expressions over x only.'
        });
    }
    const rawComponents = record['components'];
    if (!Array.isArray(rawComponents)) {
        issues.push({
            severity: 'error',
            category: 'driftTerms',
            code: 'invalid-velocity-components',
            message: `Advection term ${termPath} is missing its spatial velocity components.`,
            path: `${termPath}.velocity`,
            suggestion: 'Give one scalar expression per mesh dimension (2 or 3).'
        });
        return;
    }
    const expected = meshDimension !== undefined && meshDimension >= 2 ? meshDimension : undefined;
    if (expected !== undefined && rawComponents.length !== expected) {
        issues.push({
            severity: 'error',
            category: 'driftTerms',
            code: 'invalid-velocity-components',
            message: `Advection term ${termPath} has ${rawComponents.length} spatial velocity components for a ${expected}D mesh.`,
            path: `${termPath}.velocity`,
            suggestion: `Give exactly ${expected} components, one per ambient dimension.`
        });
    } else if (expected === undefined && rawComponents.length !== 2 && rawComponents.length !== 3) {
        issues.push({
            severity: 'error',
            category: 'driftTerms',
            code: 'invalid-velocity-components',
            message: `Advection term ${termPath} has ${rawComponents.length} spatial velocity components; give 2 or 3.`,
            path: `${termPath}.velocity`,
            suggestion: 'Give one scalar expression per ambient dimension (2 or 3).'
        });
    }
    rawComponents.forEach((component, index) => {
        if (typeof component !== 'string' || component.trim().length === 0) {
            issues.push({
                severity: 'error',
                category: 'driftTerms',
                code: 'invalid-velocity-components',
                message: `Advection term ${termPath} has an empty spatial velocity component ${index}.`,
                path: `${termPath}.velocity`,
                suggestion: 'Write 0.0 for a zero component; empty expressions are refused.'
            });
        } else if (/\bt\b/.test(component)) {
            issues.push({
                severity: 'error',
                category: 'driftTerms',
                code: 'invalid-velocity-expression',
                message: `Advection term ${termPath} spatial velocity component ${index} references t; spatial velocity expressions are static.`,
                path: `${termPath}.velocity`,
                suggestion: 'Remove t from the component; use a callable(t) velocity for time dependence.'
            });
        }
    });
}

function validateDriftTerms(state: FestimState, issues: FestimValidationIssue[]): void {
    const legacy = (state as unknown as Record<string, unknown>)['advectionTerms'] as FestimDriftTerm[] | undefined;
    const legacyList = Array.isArray(legacy) ? legacy : undefined;
    if (legacyList !== undefined && legacyList.length > 0) {
        issues.push({
            severity: 'warning',
            category: 'driftTerms',
            code: 'deprecated-advection-terms',
            message: 'advection_terms is deprecated; use drift_terms.',
            path: 'advectionTerms',
            suggestion: 'Move advection terms into driftTerms.'
        });
    }
    const terms: FestimDriftTerm[] = [...(state.driftTerms ?? []), ...(legacyList ?? [])];
    if (terms.length === 0) {
        return;
    }
    const { volumeIds, speciesIds } = idSets(state);
    const temperature = state.temperature[0];
    const temperatureIsConstant = temperature !== undefined && temperature.kind === 'constant';
    // Minimum 1D cell size feeds the Pe = |v|h/D advisory.
    let spacing: number | undefined;
    if (Array.isArray(state.mesh) && state.mesh[0]?.kind === 'mesh1d') {
        const mesh = state.mesh[0];
        const vertices = mesh.vertices ?? (Array.isArray(mesh.blocks) ? mesh.blocks.flat() : undefined);
        if (Array.isArray(vertices) && vertices.length >= 2) {
            const sorted = [...vertices].sort((a, b) => a - b);
            let minimum = Number.POSITIVE_INFINITY;
            for (let index = 1; index < sorted.length; index++) {
                const delta = sorted[index] - sorted[index - 1];
                if (delta > 0 && delta < minimum) {
                    minimum = delta;
                }
            }
            if (Number.isFinite(minimum)) {
                spacing = minimum;
            }
        }
    }
    const diffusion = (() => {
        if (!Array.isArray(state.materials) || state.materials.length === 0) {
            return undefined;
        }
        const material = state.materials[0];
        return typeof material.d0 === 'number' && Number.isFinite(material.d0) ? material.d0 : undefined;
    })();
    const meshDimension = meshDimensionForValidation(state);
    for (const term of terms) {
        const termPath = `driftTerms.${term.id ?? '?'}`;
        if (term.speciesId !== undefined && !speciesIds.has(term.speciesId)) {
            issues.push({
                severity: 'error',
                category: 'driftTerms',
                code: 'unknown-species',
                message: `Drift term ${termPath} references unknown species ${term.speciesId}.`,
                path: `${termPath}.speciesId`,
                suggestion: 'Pick a defined species.'
            });
        }
        if (term.subdomainId !== undefined && !volumeIds.has(term.subdomainId)) {
            issues.push({
                severity: 'error',
                category: 'driftTerms',
                code: 'unknown-volume',
                message: `Drift term ${termPath} references unknown volume ${term.subdomainId}.`,
                path: `${termPath}.subdomainId`,
                suggestion: 'Pick a defined volume subdomain.'
            });
        }
        if (term.subdomainId !== undefined) {
            const target = (state.subdomains ?? []).find((entry) => entry.kind === 'volume' && entry.id === term.subdomainId);
            if (target?.dim === 0) {
                issues.push({
                    severity: 'error',
                    category: 'driftTerms',
                    code: 'drift.terms.point-manifold',
                    message: `Drift term ${termPath} targets a point manifold (dim=0), which carries storage and reactions but no tangential transport.`,
                    path: termPath,
                    suggestion: 'Move the drift term to a higher-dimensional manifold, or remove it.'
                });
            }
        }
        if (term.kind === 'soret') {
            const qStar = numericField(term, 'qStar', 'q_star', 'Q_star', 'qstar');
            const qStarValue = term.qStar ?? qStar;
            if (qStarValue === undefined) {
                issues.push({
                    severity: 'error',
                    category: 'driftTerms',
                    code: 'missing-q-star',
                    message: `Soret term ${termPath} is missing Q*.`,
                    path: `${termPath}.qStar`,
                    suggestion: 'Provide the heat of transport Q* in eV.'
                });
            } else if (typeof qStarValue === 'number') {
                if (!Number.isFinite(qStarValue)) {
                    issues.push({
                        severity: 'error',
                        category: 'driftTerms',
                        code: 'invalid-q-star',
                        message: `Soret term ${termPath} has an invalid Q*.`,
                        path: `${termPath}.qStar`,
                        suggestion: 'Use a finite heat of transport in eV.'
                    });
                } else if (qStarValue === 0) {
                    issues.push({
                        severity: 'warning',
                        category: 'driftTerms',
                        code: 'zero-velocity',
                        message: `Soret term ${termPath} has zero drift velocity (Q* = 0).`,
                        path: `${termPath}.qStar`,
                        suggestion: 'Use a non-zero heat of transport.'
                    });
                }
            } else if (!isCallableValue(qStarValue) && !callableExprOk(qStarValue)) {
                issues.push({
                    severity: 'error',
                    category: 'driftTerms',
                    code: 'invalid-q-star',
                    message: `Soret term ${termPath} has an unsupported Q*.`,
                    path: `${termPath}.qStar`,
                    suggestion: 'Use a constant or callable heat of transport in eV.'
                });
            }
            if (temperatureIsConstant) {
                issues.push({
                    severity: 'warning',
                    category: 'driftTerms',
                    code: 'uniform-temperature',
                    message: `Soret term ${termPath} vanishes for a spatially uniform temperature.`,
                    path: termPath,
                    suggestion: 'Give the temperature as a function of x, or couple a heat problem.'
                });
            }
        } else if (term.kind === 'electromigration') {
            const charge = numericField(term, 'charge', 'z');
            if (charge === undefined) {
                issues.push({
                    severity: 'error',
                    category: 'driftTerms',
                    code: 'missing-charge',
                    message: `Electromigration term ${termPath} is missing a charge.`,
                    path: `${termPath}.charge`,
                    suggestion: 'Provide the charge number z (+1 for a proton, -1 for an electron).'
                });
            } else if (charge === 0) {
                issues.push({
                    severity: 'warning',
                    category: 'driftTerms',
                    code: 'zero-velocity',
                    message: `Electromigration term ${termPath} has zero drift velocity (z = 0).`,
                    path: `${termPath}.charge`,
                    suggestion: 'Use a non-zero charge number.'
                });
            }
            const potential = valueField(term, 'potential');
            if (potential === undefined) {
                issues.push({
                    severity: 'error',
                    category: 'driftTerms',
                    code: 'missing-potential',
                    message: `Electromigration term ${termPath} is missing a potential.`,
                    path: `${termPath}.potential`,
                    suggestion: 'Provide the electric potential in V.'
                });
            } else if (typeof potential === 'number') {
                if (!Number.isFinite(potential)) {
                    issues.push({
                        severity: 'error',
                        category: 'driftTerms',
                        code: 'invalid-potential',
                        message: `Electromigration term ${termPath} has an invalid potential.`,
                        path: `${termPath}.potential`,
                        suggestion: 'Use a finite potential in V.'
                    });
                } else {
                    issues.push({
                        severity: 'warning',
                        category: 'driftTerms',
                        code: 'uniform-potential',
                        message: `Electromigration term ${termPath} vanishes for a spatially uniform potential.`,
                        path: `${termPath}.potential`,
                        suggestion: 'Give the potential as a function of x.'
                    });
                }
            } else if (!isCallableValue(potential) && !callableExprOk(potential)) {
                issues.push({
                    severity: 'error',
                    category: 'driftTerms',
                    code: 'invalid-potential',
                    message: `Electromigration term ${termPath} has an unsupported potential.`,
                    path: `${termPath}.potential`,
                    suggestion: 'Use a constant or callable potential in V.'
                });
            }
        } else if (term.kind === 'stress') {
            // Stress-assisted diffusion: `J = -D ∇c + D c V_H/(R T) ∇σ_h`.
            const stressFieldOk = (value: unknown): boolean => {
                if (typeof value === 'number') {
                    return Number.isFinite(value);
                }
                if (isTCallableValue(value)) {
                    return !containsSpatialOrThermalVariable(value.expr);
                }
                return callableExprOk(value);
            };
            // A constant (or time-only) stress has no spatial gradient, so the term is inert.
            const stressIsUniform = (value: unknown): boolean => {
                if (typeof value === 'number') {
                    return true;
                }
                if (isTCallableValue(value)) {
                    return true;
                }
                if (!isCallableValue(value)) {
                    return false;
                }
                const args = callableArgs(value);
                if (args !== undefined) {
                    return args.every((arg) => arg === 't');
                }
                return !/\b[xT]\b/.test(value.expr ?? '');
            };
            const partialMolarVolume = valueField(term, 'partialMolarVolume', 'partial_molar_volume');
            if (partialMolarVolume === undefined) {
                issues.push({
                    severity: 'error',
                    category: 'driftTerms',
                    code: 'missing-partial-molar-volume',
                    message: `Stress drift term ${termPath} is missing the partial molar volume V_H.`,
                    path: `${termPath}.partialMolarVolume`,
                    suggestion: 'Provide V_H in m3/mol (for example 2.0e-6 for hydrogen in iron).'
                });
            } else if (!stressFieldOk(partialMolarVolume)) {
                issues.push({
                    severity: 'error',
                    category: 'driftTerms',
                    code: 'invalid-partial-molar-volume',
                    message: `Stress drift term ${termPath} has an invalid partial molar volume.`,
                    path: `${termPath}.partialMolarVolume`,
                    suggestion: 'Use a finite V_H in m3/mol or a callable of x, t, and/or T.'
                });
            } else if (typeof partialMolarVolume === 'number' && partialMolarVolume === 0) {
                issues.push({
                    severity: 'warning',
                    category: 'driftTerms',
                    code: 'zero-velocity',
                    message: `Stress drift term ${termPath} has zero drift velocity (V_H = 0).`,
                    path: `${termPath}.partialMolarVolume`,
                    suggestion: 'Use a non-zero partial molar volume.'
                });
            }
            const hydrostaticStress = valueField(term, 'hydrostaticStress', 'hydrostatic_stress');
            if (hydrostaticStress === undefined) {
                issues.push({
                    severity: 'error',
                    category: 'driftTerms',
                    code: 'missing-hydrostatic-stress',
                    message: `Stress drift term ${termPath} is missing the hydrostatic stress σ_h.`,
                    path: `${termPath}.hydrostaticStress`,
                    suggestion: 'Provide σ_h in Pa, positive in tension, from a mechanics solve or a callable.'
                });
            } else if (!stressFieldOk(hydrostaticStress)) {
                issues.push({
                    severity: 'error',
                    category: 'driftTerms',
                    code: 'invalid-hydrostatic-stress',
                    message: `Stress drift term ${termPath} has an invalid hydrostatic stress.`,
                    path: `${termPath}.hydrostaticStress`,
                    suggestion: 'Use a finite σ_h in Pa or a callable of x, t, and/or T.'
                });
            } else if (stressIsUniform(hydrostaticStress)) {
                issues.push({
                    severity: 'warning',
                    category: 'driftTerms',
                    code: 'uniform-stress',
                    message: `Stress drift term ${termPath} has no stress gradient (σ_h is spatially uniform); the term is inert.`,
                    path: `${termPath}.hydrostaticStress`,
                    suggestion: 'Give σ_h as a function of x, or pass the hydrostatic part of a mechanics stress field.'
                });
            }
        } else if (term.kind === 'advection') {
            const velocity = valueField(term, 'velocity') as FestimVelocityField | FestimCallableValue | undefined;
            if (velocity === undefined) {
                issues.push({
                    severity: 'error',
                    category: 'driftTerms',
                    code: 'missing-velocity',
                    message: `Advection term ${termPath} is missing a velocity field.`,
                    path: `${termPath}.velocity`,
                    suggestion: 'Upload a fem.Function velocity field or give a callable of t.'
                });
            } else {
                const record = velocity as unknown as Record<string, unknown>;
                const velocityKind = typeof record['kind'] === 'string' ? (record['kind'] as string) : undefined;
                if (velocityKind === 'fem-function' || velocityKind === 'callable-t') {
                    const field = velocity as FestimVelocityField;
                    if (field.kind === 'fem-function') {
                        const checkpoint = field.checkpoint;
                        if (checkpoint !== undefined) {
                            validateCheckpointImport(checkpoint, `${termPath}.velocity.checkpoint`, 'driftTerms', issues, {
                                requireName: true
                            });
                            const firstMeshId = state.mesh[0]?.id;
                            if (checkpoint.meshId !== undefined && firstMeshId !== undefined && checkpoint.meshId !== firstMeshId) {
                                issues.push({
                                    severity: 'error',
                                    category: 'driftTerms',
                                    code: 'velocity-checkpoint-mesh',
                                    message: `Advection term ${termPath} uploads a velocity checkpoint on a different mesh.`,
                                    path: `${termPath}.velocity.checkpoint.meshId`,
                                    suggestion:
                                        'Upload a checkpoint written on the model mesh; velocity fields are not interpolated across meshes.'
                                });
                            }
                        } else if (typeof field.filename !== 'string' || field.filename.trim().length === 0) {
                            issues.push({
                                severity: 'error',
                                category: 'driftTerms',
                                code: 'missing-velocity-file',
                                message: `Advection term ${termPath} is missing a velocity file.`,
                                path: `${termPath}.velocity`,
                                suggestion: 'Upload the fem.Function velocity field.'
                            });
                        }
                    } else if (field.kind === 'callable-t') {
                        if (typeof field.expr !== 'string' || field.expr.trim().length === 0) {
                            issues.push({
                                severity: 'error',
                                category: 'driftTerms',
                                code: 'invalid-callable',
                                message: `Advection term ${termPath} has an empty velocity callable.`,
                                path: `${termPath}.velocity`,
                                suggestion: 'Provide a callable of t returning a fem.Function.'
                            });
                        }
                        if (field.args !== undefined && !(field.args.length === 1 && field.args[0] === 't')) {
                            issues.push({
                                severity: 'error',
                                category: 'driftTerms',
                                code: 'invalid-callable',
                                message: 'velocity function can only be a function of time arg t',
                                path: `${termPath}.velocity`,
                                suggestion: 'Use exactly callable(t); x-bearing velocity callables are not allowed.'
                            });
                        }
                    }
                } else if (velocityKind === 'expression') {
                    validateSpatialVelocityExpression(velocity, termPath, meshDimension, issues);
                } else if (isCallableValue(velocity)) {
                    const args = callableArgs(velocity);
                    if (args !== undefined && !(args.length === 1 && args[0] === 't')) {
                        issues.push({
                            severity: 'error',
                            category: 'driftTerms',
                            code: 'invalid-callable',
                            message: 'velocity function can only be a function of time arg t',
                            path: `${termPath}.velocity`,
                            suggestion: 'Use exactly callable(t); x-bearing velocity callables are not allowed.'
                        });
                    }
                } else if (typeof velocity !== 'object') {
                    issues.push({
                        severity: 'error',
                        category: 'driftTerms',
                        code: 'invalid-velocity',
                        message: `Advection term ${termPath} has an unsupported velocity.`,
                        path: `${termPath}.velocity`,
                        suggestion: 'Use an uploaded fem.Function or a callable of t.'
                    });
                }
            }
            const magnitude = numericField(term, 'velocityMagnitude', 'velocity_magnitude');
            if (magnitude !== undefined) {
                if (magnitude === 0) {
                    issues.push({
                        severity: 'warning',
                        category: 'driftTerms',
                        code: 'zero-velocity',
                        message: `Advection term ${termPath} has zero drift velocity.`,
                        path: `${termPath}.velocityMagnitude`,
                        suggestion: 'Use a non-zero velocity magnitude.'
                    });
                } else if (magnitude > 0 && spacing !== undefined && diffusion !== undefined && diffusion > 0) {
                    const pe = (magnitude * spacing) / diffusion;
                    if (pe > 1) {
                        issues.push({
                            severity: 'warning',
                            category: 'driftTerms',
                            code: 'high-peclet',
                            message: `Advection term ${termPath} has cell Peclet Pe = |v|h/D of ${pe.toPrecision(2)}; high Pe oscillates, refine the mesh.`,
                            path: `${termPath}.velocityMagnitude`,
                            suggestion: 'Refine the mesh where velocity is large.'
                        });
                    }
                }
            }
        } else {
            issues.push({
                severity: 'error',
                category: 'driftTerms',
                code: 'unsupported-drift-kind',
                message: `Drift term ${termPath} uses kind '${term.kind}'.`,
                path: termPath,
                suggestion: 'Use soret, electromigration, advection, or stress.'
            });
        }
    }
    const hasOutflow = (state.boundaryConditions ?? []).some((entry) => entry.kind === 'outflow');
    if (!hasOutflow) {
        issues.push({
            severity: 'warning',
            category: 'boundaryConditions',
            code: 'missing-outflow',
            message: 'Drift terms act with no OutflowBC; an untagged outlet is a closed end.',
            path: 'boundaryConditions',
            suggestion: 'Add an OutflowBC on the outlet surface that carries the species out.'
        });
    }
}

/** Validate checkpoint imports (`read_function_from_file` temperature, initial conditions, and sources). */
function validateCheckpointImport(
    checkpoint: FestimCheckpointImport | undefined,
    path: string,
    category: FestimValidationIssue['category'],
    issues: FestimValidationIssue[],
    options?: { sourceFormat?: string; requireName?: boolean }
): void {
    if (checkpoint === undefined) {
        return;
    }
    if (typeof checkpoint.filename !== 'string' || checkpoint.filename.trim().length === 0) {
        issues.push({
            severity: 'error',
            category,
            code: 'missing-checkpoint-file',
            message: `Checkpoint ${path} is missing a filename.`,
            path,
            suggestion: 'Pick a checkpoint file (.bp or .h5).'
        });
        return;
    }
    const format = (options?.sourceFormat ?? '').toLowerCase();
    const filename = checkpoint.filename.trim().toLowerCase();
    if (FESTIM_VIZ_FORMATS.has(format) || filename.endsWith('.xdmf') || filename.endsWith('.vtkhdf') || filename.endsWith('.vtx')) {
        issues.push({
            severity: 'error',
            category,
            code: 'viz-checkpoint-refused',
            message:
                'Visualisation formats cannot be read back: they store values interpolated onto mesh nodes, not a dofmap. Write a checkpoint export (format="checkpoint") instead.',
            path,
            suggestion: 'Use a checkpoint export (.bp or .h5), not a visualisation file.'
        });
        return;
    }
    if (!filename.endsWith('.bp') && !filename.endsWith('.h5')) {
        issues.push({
            severity: 'error',
            category,
            code: 'invalid-checkpoint-file',
            message: `Checkpoint ${path} does not point at a .bp or .h5 file.`,
            path,
            suggestion: 'Use the checkpoint file written by a format="checkpoint" export (.bp or .h5).'
        });
    }
    if (options?.requireName === true && (typeof checkpoint.name !== 'string' || checkpoint.name.trim().length === 0)) {
        issues.push({
            severity: 'error',
            category,
            code: 'missing-checkpoint-name',
            message: `Checkpoint ${path} is missing the stored function name.`,
            path: `${path}.name`,
            suggestion: 'Enter the name the function was written under (the species name for concentration restarts).'
        });
    }
    if (checkpoint.backend !== undefined && checkpoint.backend !== 'adios2' && checkpoint.backend !== 'h5py') {
        issues.push({
            severity: 'error',
            category,
            code: 'invalid-checkpoint-backend',
            message: `Checkpoint ${path} uses backend '${checkpoint.backend}'.`,
            path,
            suggestion: 'Use adios2 (.bp) or h5py (.h5).'
        });
    } else {
        const inferred = inferCheckpointBackend(filename);
        if (checkpoint.backend !== undefined && inferred !== undefined && checkpoint.backend !== inferred) {
            issues.push({
                severity: 'error',
                category,
                code: 'checkpoint-backend-mismatch',
                message: `Checkpoint ${path} uses backend '${checkpoint.backend}' for a ${inferred === 'h5py' ? '.h5' : '.bp'} file.`,
                path: `${path}.backend`,
                suggestion: `Use ${inferred} for this file, or change the filename extension.`
            });
        }
    }
    if (
        checkpoint.timestamp !== undefined &&
        (typeof checkpoint.timestamp !== 'number' || !Number.isFinite(checkpoint.timestamp) || checkpoint.timestamp < 0)
    ) {
        issues.push({
            severity: 'error',
            category,
            code: 'invalid-checkpoint-timestamp',
            message: `Checkpoint ${path} has an invalid timestamp.`,
            path: `${path}.timestamp`,
            suggestion: 'Use a finite timestamp in seconds (>= 0).'
        });
    }
    if (checkpoint.order !== undefined && (!Number.isInteger(checkpoint.order) || checkpoint.order < 0)) {
        issues.push({
            severity: 'error',
            category,
            code: 'invalid-checkpoint-order',
            message: `Checkpoint ${path} has an invalid function-space order.`,
            path,
            suggestion: 'Use a non-negative integer order matching the written space.'
        });
    }
    if (checkpoint.family !== undefined && (typeof checkpoint.family !== 'string' || checkpoint.family.trim().length === 0)) {
        issues.push({
            severity: 'error',
            category,
            code: 'invalid-checkpoint-family',
            message: `Checkpoint ${path} has an invalid function-space family.`,
            path,
            suggestion: 'Use the family the checkpoint was written with (P by default).'
        });
    }
}

/** Validate checkpoint entries (temperature, initial-condition, and source checkpoints). */
function validateCheckpointEntries(state: FestimState, issues: FestimValidationIssue[]): void {
    for (const temperature of state.temperature ?? []) {
        if (temperature.kind !== 'checkpoint') {
            continue;
        }
        const temperaturePath = `temperature.${temperature.id ?? '?'}`;
        const checkpoint: FestimCheckpointImport = {
            filename: temperature.file ?? '',
            name: temperature.checkpointName,
            timestamp: temperature.checkpointTimestamp,
            backend: temperature.checkpointBackend,
            family: temperature.checkpointFamily,
            order: temperature.checkpointOrder,
            meshId: temperature.checkpointMeshId
        };
        validateCheckpointImport(checkpoint, temperaturePath, 'temperature', issues, {
            sourceFormat: temperature.checkpointSourceFormat
        });
    }
    for (const entry of state.initialConditions ?? []) {
        const entryPath = `initialConditions.${entry.id ?? '?'}`;
        const checkpoint = valueField(entry, 'checkpoint') as FestimCheckpointImport | undefined;
        validateCheckpointImport(checkpoint, entryPath, 'initialConditions', issues, { requireName: true });
        if (checkpoint !== undefined) {
            const dependent = valueField(entry, 'speciesDependentValue', 'species_dependent_value');
            const hasValue = valueField(entry, 'value') !== undefined || (isRecordValue(dependent) && Object.keys(dependent).length > 0);
            if (hasValue) {
                issues.push({
                    severity: 'warning',
                    category: 'initialConditions',
                    code: 'checkpoint-value-conflict',
                    message: `Initial condition ${entryPath} sets both a checkpoint and a value; the checkpoint takes precedence.`,
                    path: entryPath,
                    suggestion: 'Remove the unused constant/expression value or the checkpoint.'
                });
            }
        }
    }
    for (const source of state.sources ?? []) {
        const sourcePath = `sources.${source.id ?? '?'}`;
        const checkpoint = valueField(source, 'checkpoint') as FestimCheckpointImport | undefined;
        validateCheckpointImport(checkpoint, sourcePath, 'sources', issues, { requireName: true });
        if (checkpoint !== undefined) {
            const dependent = valueField(source, 'speciesDependentValue', 'species_dependent_value');
            const hasValue =
                valueField(source, 'value') !== undefined ||
                source.implantation !== undefined ||
                (isRecordValue(dependent) && Object.keys(dependent).length > 0);
            if (hasValue) {
                issues.push({
                    severity: 'warning',
                    category: 'sources',
                    code: 'checkpoint-value-conflict',
                    message: `Source ${sourcePath} sets both a checkpoint and a value; the checkpoint takes precedence.`,
                    path: sourcePath,
                    suggestion: 'Remove the unused value/implantation or the checkpoint.'
                });
            }
        }
    }
}

/** Push one CFD/handoff error finding. */
function pushCfdIssue(
    issues: FestimValidationIssue[],
    category: FestimValidationIssue['category'],
    code: string,
    path: string,
    message: string,
    suggestion: string
): void {
    issues.push({ severity: 'error', category, code, path, message, suggestion });
}

/** Whether a persisted path is absolute; project files store project-relative paths only. */
function isAbsoluteProjectPath(value: string): boolean {
    return value.startsWith('/') || value.startsWith('\\') || /^[a-zA-Z]:[\\/]/.test(value);
}

/** Read one Arrhenius diffusion value for a species (scalar material or per-species map). */
function materialDiffusionValue(material: FestimMaterial, field: 'd0' | 'eD', species: FestimSpecies | undefined): number | undefined {
    const value = material[field];
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : undefined;
    }
    if (!isRecordValue(value)) {
        return undefined;
    }
    const name = species !== undefined && typeof species.name === 'string' ? species.name : undefined;
    if (name === undefined || !Object.prototype.hasOwnProperty.call(value, name)) {
        return undefined;
    }
    const entry = value[name];
    return typeof entry === 'number' && Number.isFinite(entry) ? entry : undefined;
}

/**
 * Mobile species that resolve to a material. Continuous problems solve one
 * global species set, so every mobile species belongs to the material; the
 * discontinuous family resolves species through the material's volume
 * subdomains. A material bound to no volume keeps the global fallback.
 */
function cfdMaterialMobileSpecies(state: FestimState, material: FestimMaterial): FestimSpecies[] {
    const mobile = (Array.isArray(state.species) ? state.species : []).filter((species) => species.mobile === true);
    const volumeIds = new Set<number>();
    for (const subdomain of Array.isArray(state.subdomains) ? state.subdomains : []) {
        if (subdomain.kind !== 'volume' || subdomain.dim !== undefined) {
            continue;
        }
        const boundById = subdomain.materialId === material.id;
        const boundByName =
            subdomain.materialId === undefined &&
            typeof material.name === 'string' &&
            material.name.trim().length > 0 &&
            subdomain.material === material.name;
        if (boundById || boundByName) {
            volumeIds.add(subdomain.id);
        }
    }
    if (readProblemKind(state) !== 'discontinuous' || volumeIds.size === 0) {
        return mobile;
    }
    return mobile.filter(
        (species) =>
            !Array.isArray(species.subdomains) || species.subdomains.length === 0 || species.subdomains.some((id) => volumeIds.has(id))
    );
}

/** Validate the mesh wiring an imported CFD case requires (`mesh[0]`, volume 1, patch tags). */
function validateCfdMeshWiring(state: FestimState, entry: FestimCfdImport, cfdPath: string, issues: FestimValidationIssue[]): void {
    const meshEntries = Array.isArray(state.mesh) ? state.mesh : [];
    if (meshEntries.length === 0) {
        pushCfdIssue(
            issues,
            'mesh',
            'cfd.missing-path',
            `${cfdPath}.meshFile`,
            'The CFD import is not attached to a mesh; mesh[0] is missing.',
            'Re-import the CFD case so it writes and attaches its XDMF volume/facet pair.'
        );
        return;
    }
    if (meshEntries.length > 1) {
        pushCfdIssue(
            issues,
            'mesh',
            'cfd.mesh-mismatch',
            'mesh',
            `The CFD import owns the only mesh, but the case holds ${meshEntries.length} mesh entries.`,
            'Keep the imported XDMF mesh as the single mesh entry.'
        );
    }
    const mesh = meshEntries[0];
    if (!mesh || mesh.kind !== 'xdmf') {
        pushCfdIssue(
            issues,
            'mesh',
            'cfd.mesh-mismatch',
            'mesh.0',
            `Mesh 0 must be the imported XDMF mesh (found kind '${mesh?.kind ?? 'missing'}').`,
            'Attach the XDMF volume/facet pair written by the CFD import.'
        );
    } else {
        if (typeof entry.meshFile === 'string' && entry.meshFile.trim().length > 0 && mesh.volumeFile !== entry.meshFile) {
            pushCfdIssue(
                issues,
                'mesh',
                'cfd.mesh-mismatch',
                `${cfdPath}.meshFile`,
                `Mesh 0 uses volume file '${mesh.volumeFile ?? ''}' instead of the imported '${entry.meshFile}'.`,
                'Re-import the case or restore the imported XDMF volume file.'
            );
        }
        if (typeof entry.facetFile === 'string' && entry.facetFile.trim().length > 0 && mesh.facetFile !== entry.facetFile) {
            pushCfdIssue(
                issues,
                'mesh',
                'cfd.mesh-mismatch',
                `${cfdPath}.facetFile`,
                `Mesh 0 uses facet file '${mesh.facetFile ?? ''}' instead of the imported '${entry.facetFile}'.`,
                'Re-import the case or restore the imported XDMF facet file.'
            );
        }
    }
    const bulkVolumeIds = new Set<number>();
    const surfaceIds = new Set<number>();
    for (const subdomain of Array.isArray(state.subdomains) ? state.subdomains : []) {
        if (!Number.isInteger(subdomain.id)) {
            continue;
        }
        if (subdomain.kind === 'volume' && subdomain.dim === undefined) {
            bulkVolumeIds.add(subdomain.id);
        } else if (subdomain.kind === 'surface' && subdomain.dim === undefined) {
            surfaceIds.add(subdomain.id);
        }
    }
    if (!bulkVolumeIds.has(1)) {
        pushCfdIssue(
            issues,
            'mesh',
            'cfd.mesh-mismatch',
            'subdomains',
            'The CFD import expects volume subdomain 1 (the imported volume tag).',
            'Re-import the case so the volume tag and its subdomain are created together.'
        );
    }
    for (const patch of Array.isArray(entry.patches) ? entry.patches : []) {
        if (patch === null || typeof patch !== 'object') {
            continue;
        }
        const tag = (patch as CfdPatch).tag;
        if (!Number.isInteger(tag) || tag <= 0) {
            continue;
        }
        if (!surfaceIds.has(tag)) {
            pushCfdIssue(
                issues,
                'mesh',
                'cfd.mesh-mismatch',
                `${cfdPath}.patches.${tag}`,
                `Patch '${(patch as CfdPatch).name ?? tag}' has tag ${tag}, but no surface subdomain uses it.`,
                'Re-import the case so every patch tag becomes a surface subdomain.'
            );
        }
    }
}

/** Validate one CFD import entry (paths, fields, source, diffusivity, patches, mesh wiring). */
function validateCfdImportEntry(state: FestimState, entry: FestimCfdImport, cfdPath: string, issues: FestimValidationIssue[]): void {
    const raw = entry as unknown as Record<string, unknown>;
    const pathFields: Array<[keyof Pick<FestimCfdImport, 'casePath' | 'meshFile' | 'facetFile' | 'checkpointFile'>, string]> = [
        ['casePath', 'Case path'],
        ['meshFile', 'Mesh file'],
        ['facetFile', 'Facet file'],
        ['checkpointFile', 'Checkpoint file']
    ];
    for (const [field, label] of pathFields) {
        const value = raw[field];
        if (typeof value !== 'string' || value.trim().length === 0) {
            pushCfdIssue(
                issues,
                'mesh',
                'cfd.missing-path',
                `${cfdPath}.${field}`,
                `${label} is missing.`,
                'Re-import the CFD case; every path is stored project-relative.'
            );
        } else if (isAbsoluteProjectPath(value.trim())) {
            pushCfdIssue(
                issues,
                'mesh',
                'cfd.missing-path',
                `${cfdPath}.${field}`,
                `${label} '${value}' is absolute; project files store project-relative paths.`,
                'Re-import the case from inside the project so the path is project-relative.'
            );
        }
    }
    const sourceTime = raw['sourceTime'];
    if (!isFiniteNumber(sourceTime) || sourceTime < 0) {
        pushCfdIssue(
            issues,
            'mesh',
            'cfd.invalid-source-time',
            `${cfdPath}.sourceTime`,
            'The CFD source time must be a finite number >= 0.',
            'Pick an available case time (0 or later).'
        );
    }
    const cellType = raw['cellType'];
    if (cellType !== 'hexahedron' && cellType !== 'tetrahedron') {
        pushCfdIssue(
            issues,
            'mesh',
            'cfd.invalid-cell-type',
            `${cfdPath}.cellType`,
            `The CFD mesh cell type '${String(cellType)}' is not supported.`,
            'Use a case with a single hexahedron or tetrahedron cell type.'
        );
    }
    const cellCount = raw['cellCount'];
    if (typeof cellCount !== 'number' || !Number.isInteger(cellCount) || cellCount <= 0) {
        pushCfdIssue(
            issues,
            'mesh',
            'cfd.invalid-cell-count',
            `${cfdPath}.cellCount`,
            'The CFD mesh cell count must be a positive integer.',
            'Re-import the case so the inspected cell count is stored.'
        );
    }
    const fields = raw['fields'];
    if (typeof fields !== 'object' || fields === null || Array.isArray(fields)) {
        pushCfdIssue(
            issues,
            'mesh',
            'cfd.invalid-fields',
            `${cfdPath}.fields`,
            'The CFD checkpoint field names are missing.',
            'Re-import the case so U, T, nut, and D_eff are mapped.'
        );
    } else {
        const fieldRecord = fields as Record<string, unknown>;
        const mismatched: string[] = [];
        if (fieldRecord['velocity'] !== 'U') {
            mismatched.push("velocity (expected 'U')");
        }
        if (fieldRecord['temperature'] !== 'T') {
            mismatched.push("temperature (expected 'T')");
        }
        if (fieldRecord['turbulentViscosity'] !== 'nut') {
            mismatched.push("turbulentViscosity (expected 'nut')");
        }
        if (fieldRecord['diffusivity'] !== 'D_eff') {
            mismatched.push("diffusivity (expected 'D_eff')");
        }
        if (
            fieldRecord['source'] !== undefined &&
            (typeof fieldRecord['source'] !== 'string' || fieldRecord['source'].trim().length === 0)
        ) {
            mismatched.push('source (expected a non-empty checkpoint name)');
        }
        if (mismatched.length > 0) {
            pushCfdIssue(
                issues,
                'mesh',
                'cfd.invalid-fields',
                `${cfdPath}.fields`,
                `The CFD checkpoint field names do not match the import contract: ${mismatched.join(', ')}.`,
                'Re-import the case so the checkpoint names are U, T, nut, and D_eff.'
            );
        }
    }
    const patches = raw['patches'];
    if (!Array.isArray(patches)) {
        pushCfdIssue(
            issues,
            'mesh',
            'cfd.duplicate-patches',
            `${cfdPath}.patches`,
            'The CFD patches must be a list of named patches with unique positive integer tags.',
            'Re-import the case so every boundary patch is recorded once.'
        );
    } else {
        const names = new Set<string>();
        const tags = new Set<number>();
        for (const patch of patches) {
            if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
                pushCfdIssue(
                    issues,
                    'mesh',
                    'cfd.duplicate-patches',
                    `${cfdPath}.patches`,
                    'A CFD patch entry is not an object.',
                    'Re-import the case so every patch carries a name, type, and tag.'
                );
                continue;
            }
            const patchRecord = patch as Record<string, unknown>;
            const name = typeof patchRecord['name'] === 'string' ? patchRecord['name'].trim() : '';
            if (name.length === 0) {
                pushCfdIssue(
                    issues,
                    'mesh',
                    'cfd.duplicate-patches',
                    `${cfdPath}.patches`,
                    'A CFD patch has no name.',
                    'Re-import the case so every patch is named.'
                );
            } else if (names.has(name)) {
                pushCfdIssue(
                    issues,
                    'mesh',
                    'cfd.duplicate-patches',
                    `${cfdPath}.patches`,
                    `CFD patch name '${name}' is used more than once.`,
                    'Keep each patch name unique.'
                );
            } else {
                names.add(name);
            }
            const tag = patchRecord['tag'];
            if (typeof tag !== 'number' || !Number.isInteger(tag) || tag <= 0) {
                pushCfdIssue(
                    issues,
                    'mesh',
                    'cfd.duplicate-patches',
                    `${cfdPath}.patches`,
                    `CFD patch '${name || '?'}' has an invalid tag '${String(tag)}'.`,
                    'Use a unique positive integer tag per patch.'
                );
            } else if (tags.has(tag)) {
                pushCfdIssue(
                    issues,
                    'mesh',
                    'cfd.duplicate-patches',
                    `${cfdPath}.patches.${tag}`,
                    `CFD patch tag ${tag} is used more than once.`,
                    'Keep each patch tag unique.'
                );
            } else {
                tags.add(tag);
            }
        }
    }
    const source = raw['source'];
    if (source !== undefined) {
        if (typeof source !== 'object' || source === null || Array.isArray(source)) {
            pushCfdIssue(
                issues,
                'sources',
                'cfd.invalid-source',
                `${cfdPath}.source`,
                'The CFD source mapping is not an object.',
                'Re-import the case with a source field or clear the source.'
            );
        } else {
            const sourceRecord = source as Record<string, unknown>;
            if (sourceRecord['kind'] !== 'particle' && sourceRecord['kind'] !== 'heat') {
                pushCfdIssue(
                    issues,
                    'sources',
                    'cfd.invalid-source',
                    `${cfdPath}.source.kind`,
                    `The CFD source kind '${String(sourceRecord['kind'])}' is not supported.`,
                    "Use 'particle' or 'heat'."
                );
            }
            if (typeof sourceRecord['name'] !== 'string' || sourceRecord['name'].trim().length === 0) {
                pushCfdIssue(
                    issues,
                    'sources',
                    'cfd.invalid-source',
                    `${cfdPath}.source.name`,
                    'The CFD source has no checkpoint name.',
                    'Give the source a stored checkpoint name.'
                );
            }
            if (typeof sourceRecord['unit'] !== 'string' || sourceRecord['unit'].trim().length === 0) {
                pushCfdIssue(
                    issues,
                    'sources',
                    'cfd.invalid-source',
                    `${cfdPath}.source.unit`,
                    'The CFD source has no unit.',
                    'Give the source its target unit (for example 1/m^3/s or W/m^3).'
                );
            }
            const scale = sourceRecord['scale'];
            if (!isFiniteNumber(scale) || scale <= 0) {
                pushCfdIssue(
                    issues,
                    'sources',
                    'cfd.invalid-source',
                    `${cfdPath}.source.scale`,
                    'The CFD source scale must be a finite number > 0.',
                    'Use a positive multiplier from the case field to the target unit.'
                );
            }
            const volumeIds = idSets(state).volumeIds;
            const volumeId = sourceRecord['volumeId'];
            if (typeof volumeId !== 'number' || !Number.isInteger(volumeId) || !volumeIds.has(volumeId)) {
                pushCfdIssue(
                    issues,
                    'sources',
                    'cfd.invalid-source',
                    `${cfdPath}.source.volumeId`,
                    `The CFD source references unknown volume ${String(volumeId)}.`,
                    'Pick a defined volume subdomain.'
                );
            }
            if (sourceRecord['kind'] === 'particle') {
                const speciesId = sourceRecord['speciesId'];
                const target =
                    typeof speciesId === 'number'
                        ? (Array.isArray(state.species) ? state.species : []).find((species) => species.id === speciesId)
                        : undefined;
                if (!target || target.mobile !== true) {
                    pushCfdIssue(
                        issues,
                        'sources',
                        'cfd.material-species',
                        `${cfdPath}.source.speciesId`,
                        `The particle CFD source references unknown or immobile species ${String(speciesId)}.`,
                        'Pick a defined mobile species.'
                    );
                }
            }
        }
    }
    const diffusivity = raw['diffusivity'];
    if (typeof diffusivity !== 'object' || diffusivity === null || Array.isArray(diffusivity)) {
        pushCfdIssue(
            issues,
            'materials',
            'cfd.invalid-diffusivity',
            `${cfdPath}.diffusivity`,
            'The CFD diffusivity mapping is missing.',
            'Re-import the case and select a material, a mobile species, and the diffusivity options.'
        );
    } else {
        const diffusivityRecord = diffusivity as Record<string, unknown>;
        const materialId = diffusivityRecord['materialId'];
        const material =
            typeof materialId === 'number'
                ? (Array.isArray(state.materials) ? state.materials : []).find((entryMaterial) => entryMaterial.id === materialId)
                : undefined;
        const speciesId = diffusivityRecord['speciesId'];
        const species =
            typeof speciesId === 'number'
                ? (Array.isArray(state.species) ? state.species : []).find((entrySpecies) => entrySpecies.id === speciesId)
                : undefined;
        if (!material) {
            pushCfdIssue(
                issues,
                'materials',
                'cfd.material-species',
                `${cfdPath}.diffusivity.materialId`,
                `The CFD diffusivity references unknown material ${String(materialId)}.`,
                'Pick a defined material.'
            );
        }
        if (!species) {
            pushCfdIssue(
                issues,
                'materials',
                'cfd.material-species',
                `${cfdPath}.diffusivity.speciesId`,
                `The CFD diffusivity references unknown species ${String(speciesId)}.`,
                'Pick a defined species.'
            );
        } else if (species.mobile !== true) {
            pushCfdIssue(
                issues,
                'materials',
                'cfd.material-species',
                `${cfdPath}.diffusivity.speciesId`,
                `The CFD diffusivity species '${species.name}' is not mobile.`,
                'Pick a mobile species.'
            );
        }
        if (material && species && species.mobile === true) {
            const applicable = cfdMaterialMobileSpecies(state, material);
            if (applicable.length > 1) {
                pushCfdIssue(
                    issues,
                    'materials',
                    'cfd.multiple-mobile-species',
                    `${cfdPath}.diffusivity.speciesId`,
                    `Material '${material.name}' carries ${applicable.length} mobile species; the CFD diffusivity is single-species.`,
                    'Restrict the material to one mobile species, or split it per species.'
                );
            } else if (applicable.length === 0) {
                pushCfdIssue(
                    issues,
                    'materials',
                    'cfd.material-species',
                    `${cfdPath}.diffusivity.materialId`,
                    `Material '${material.name}' carries no mobile species.`,
                    'Bind a mobile species to the material volumes.'
                );
            } else if (applicable[0].id !== species.id) {
                pushCfdIssue(
                    issues,
                    'materials',
                    'cfd.material-species',
                    `${cfdPath}.diffusivity.speciesId`,
                    `Species '${species.name}' is not the mobile species of material '${material.name}'.`,
                    'Pick the mobile species bound to the material.'
                );
            }
            if (
                materialDiffusionValue(material, 'd0', species) === undefined ||
                materialDiffusionValue(material, 'eD', species) === undefined
            ) {
                pushCfdIssue(
                    issues,
                    'materials',
                    'cfd.invalid-diffusivity',
                    `${cfdPath}.diffusivity.materialId`,
                    `Material '${material.name}' has no D_0/E_D for species '${species.name}'.`,
                    'Complete the Arrhenius pair before computing the CFD diffusivity.'
                );
            }
        }
        const schmidt = diffusivityRecord['turbulentSchmidtNumber'];
        if (!isFiniteNumber(schmidt) || schmidt <= 0) {
            pushCfdIssue(
                issues,
                'materials',
                'cfd.invalid-diffusivity',
                `${cfdPath}.diffusivity.turbulentSchmidtNumber`,
                'The turbulent Schmidt number must be a finite number > 0.',
                'Use a positive Sc_t (0.5 is a common starting point).'
            );
        }
        const delta = diffusivityRecord['stabilizationDelta'];
        if (!isFiniteNumber(delta) || delta < 0) {
            pushCfdIssue(
                issues,
                'materials',
                'cfd.invalid-diffusivity',
                `${cfdPath}.diffusivity.stabilizationDelta`,
                'The stabilization delta must be a finite number >= 0.',
                'Use a non-negative delta, or disable the stabilization term.'
            );
        }
        if (typeof diffusivityRecord['includeStabilization'] !== 'boolean') {
            pushCfdIssue(
                issues,
                'materials',
                'cfd.invalid-diffusivity',
                `${cfdPath}.diffusivity.includeStabilization`,
                'includeStabilization must be a boolean.',
                'Set includeStabilization to true or false.'
            );
        }
    }
    validateCfdMeshWiring(state, entry, cfdPath, issues);
}

/** Validate the optional CFD import collection (at most one entry). */
function validateCfdImportEntries(state: FestimState, issues: FestimValidationIssue[]): void {
    if (state.cfd === undefined) {
        return;
    }
    if (!Array.isArray(state.cfd)) {
        issues.push({
            severity: 'error',
            category: 'general',
            code: 'invalid-collection',
            message: "Section 'cfd' must be an array.",
            path: 'cfd',
            suggestion: 'Repair the project file or clear the CFD import.'
        });
        return;
    }
    if (state.cfd.length === 0) {
        return;
    }
    if (state.cfd.length > 1) {
        pushCfdIssue(
            issues,
            'general',
            'cfd.multiple-imports',
            'cfd',
            `The case holds ${state.cfd.length} CFD imports; a case imports at most one.`,
            'Remove the extra imports; re-importing updates the existing entry.'
        );
    }
    const entry = state.cfd[0];
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
        pushCfdIssue(
            issues,
            'general',
            'cfd.invalid-fields',
            'cfd.0',
            'The first CFD import entry is not an object.',
            'Repair the project file or clear the CFD import.'
        );
        return;
    }
    checkIds(
        state.cfd.filter((candidate) => candidate !== null && typeof candidate === 'object' && !Array.isArray(candidate)),
        'cfd',
        'general',
        issues
    );
    validateCfdImportEntry(state, entry, `cfd.${entry.id ?? '?'}`, issues);
}

/** Validate CFD-derived material diffusivity overrides against their import. */
function validateMaterialDiffusivityOverrides(state: FestimState, issues: FestimValidationIssue[]): void {
    if (!Array.isArray(state.materials)) {
        return;
    }
    const imports = Array.isArray(state.cfd) ? state.cfd : [];
    const speciesList = Array.isArray(state.species) ? state.species : [];
    for (const material of state.materials) {
        const rawOverride = (material as unknown as Record<string, unknown>)['diffusivity'];
        if (rawOverride === undefined) {
            continue;
        }
        const overridePath = `materials.${material.id ?? '?'}.diffusivity`;
        if (typeof rawOverride !== 'object' || rawOverride === null || Array.isArray(rawOverride)) {
            pushCfdIssue(
                issues,
                'materials',
                'materials.cfd-diffusivity-reference',
                overridePath,
                'The material diffusivity override is not an object.',
                'Re-import the CFD case or clear the override.'
            );
            continue;
        }
        const override = rawOverride as Record<string, unknown>;
        if (override['kind'] !== 'checkpoint' || override['source'] !== 'cfd') {
            pushCfdIssue(
                issues,
                'materials',
                'materials.cfd-diffusivity-reference',
                overridePath,
                "The material diffusivity override must use kind 'checkpoint' and source 'cfd'.",
                'Re-import the CFD case so the override is written with its provenance.'
            );
        }
        const importId = override['cfdImportId'];
        const cfd = imports.find((entry) => entry !== null && typeof entry === 'object' && entry.id === importId);
        if (cfd === undefined) {
            pushCfdIssue(
                issues,
                'materials',
                'materials.cfd-diffusivity-reference',
                `${overridePath}.cfdImportId`,
                `The material diffusivity override references CFD import ${String(importId)}, which is not in the case.`,
                'Re-import the CFD case, or remove the override.'
            );
            continue;
        }
        if (override['materialId'] !== material.id) {
            pushCfdIssue(
                issues,
                'materials',
                'materials.cfd-diffusivity-reference',
                `${overridePath}.materialId`,
                `The material diffusivity override references material ${String(override['materialId'])} but is stored on material ${material.id}.`,
                'Re-import the case so the override matches its host material.'
            );
        }
        const speciesId = override['speciesId'];
        const selected = typeof speciesId === 'number' ? speciesList.find((entrySpecies) => entrySpecies.id === speciesId) : undefined;
        if (!selected) {
            pushCfdIssue(
                issues,
                'materials',
                'cfd.material-species',
                `${overridePath}.speciesId`,
                `The material diffusivity override references unknown species ${String(speciesId)}.`,
                'Re-import the case with a defined mobile species.'
            );
        } else if (selected.mobile !== true) {
            pushCfdIssue(
                issues,
                'materials',
                'cfd.material-species',
                `${overridePath}.speciesId`,
                `The material diffusivity override species '${selected.name}' is not mobile.`,
                'Re-import the case with a mobile species.'
            );
        }
        const importDiffusivity = (cfd as unknown as Record<string, unknown>)['diffusivity'];
        if (typeof importDiffusivity === 'object' && importDiffusivity !== null && !Array.isArray(importDiffusivity)) {
            const importDiffusivityRecord = importDiffusivity as Record<string, unknown>;
            if (importDiffusivityRecord['materialId'] !== override['materialId'] || importDiffusivityRecord['speciesId'] !== speciesId) {
                pushCfdIssue(
                    issues,
                    'materials',
                    'materials.cfd-diffusivity-reference',
                    overridePath,
                    'The material diffusivity override does not match the import material/species selection.',
                    'Re-import the case so the override and the import select the same material and species.'
                );
            }
        }
        const applicable = cfdMaterialMobileSpecies(state, material);
        if (applicable.length > 1) {
            pushCfdIssue(
                issues,
                'materials',
                'cfd.multiple-mobile-species',
                overridePath,
                `Material '${material.name}' carries ${applicable.length} mobile species; the CFD diffusivity is single-species.`,
                'Restrict the material to one mobile species, or split it per species.'
            );
        } else if (applicable.length === 0) {
            pushCfdIssue(
                issues,
                'materials',
                'cfd.material-species',
                overridePath,
                `Material '${material.name}' carries no mobile species.`,
                'Bind a mobile species to the material volumes.'
            );
        } else if (selected !== undefined && applicable[0].id !== selected.id) {
            pushCfdIssue(
                issues,
                'materials',
                'cfd.material-species',
                overridePath,
                `Species '${selected.name}' is not the mobile species of material '${material.name}'.`,
                'Re-import the case with the mobile species bound to the material.'
            );
        }
        const checkpoint = override['checkpoint'];
        if (typeof checkpoint !== 'object' || checkpoint === null || Array.isArray(checkpoint)) {
            pushCfdIssue(
                issues,
                'materials',
                'materials.cfd-diffusivity-reference',
                `${overridePath}.checkpoint`,
                'The material diffusivity override has no checkpoint descriptor.',
                'Re-import the CFD case so the D_eff checkpoint is recorded.'
            );
        } else {
            const checkpointRecord = checkpoint as Record<string, unknown>;
            if (checkpointRecord['name'] !== 'D_eff') {
                pushCfdIssue(
                    issues,
                    'materials',
                    'materials.cfd-diffusivity-reference',
                    `${overridePath}.checkpoint.name`,
                    `The material diffusivity checkpoint name '${String(checkpointRecord['name'])}' must be 'D_eff'.`,
                    'Write the CFD diffusivity field as D_eff.'
                );
            }
            if (checkpointRecord['timestamp'] !== 0) {
                pushCfdIssue(
                    issues,
                    'materials',
                    'materials.cfd-diffusivity-reference',
                    `${overridePath}.checkpoint.timestamp`,
                    `The material diffusivity checkpoint timestamp '${String(checkpointRecord['timestamp'])}' must be 0.`,
                    'Write the frozen CFD snapshot at timestamp 0.'
                );
            }
            if (checkpointRecord['backend'] !== 'h5py') {
                pushCfdIssue(
                    issues,
                    'materials',
                    'materials.cfd-diffusivity-reference',
                    `${overridePath}.checkpoint.backend`,
                    `The material diffusivity checkpoint backend '${String(checkpointRecord['backend'])}' must be 'h5py'.`,
                    'Write the CFD field checkpoint as HDF5 (h5py).'
                );
            }
            if (typeof checkpointRecord['filename'] !== 'string' || checkpointRecord['filename'].trim().length === 0) {
                pushCfdIssue(
                    issues,
                    'materials',
                    'materials.cfd-diffusivity-reference',
                    `${overridePath}.checkpoint.filename`,
                    'The material diffusivity checkpoint has no filename.',
                    'Re-import the CFD case so the checkpoint file is recorded.'
                );
            }
        }
        if (selected !== undefined && selected.mobile === true) {
            if (
                materialDiffusionValue(material, 'd0', selected) === undefined ||
                materialDiffusionValue(material, 'eD', selected) === undefined
            ) {
                pushCfdIssue(
                    issues,
                    'materials',
                    'materials.cfd-diffusivity-reference',
                    overridePath,
                    `Material '${material.name}' lost its D_0/E_D for species '${selected.name}'; the CFD import keeps them for the D_eff calculation and provenance.`,
                    'Restore the Arrhenius pair on the material.'
                );
            }
        }
    }
}

/** Validate one enclosure scalar (constant or time-only callable; space/temperature bearing values are refused). */
function validateEnclosureScalar(value: unknown, path: string, issues: FestimValidationIssue[]): void {
    if (value === undefined) {
        return;
    }
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) {
            issues.push({
                severity: 'error',
                category: 'enclosures',
                code: 'invalid-enclosure-value',
                message: `${path} has a non-finite constant value.`,
                path,
                suggestion: 'Use a finite constant value.'
            });
        }
        return;
    }
    if (typeof value === 'string') {
        if (value.trim().length === 0) {
            issues.push({
                severity: 'error',
                category: 'enclosures',
                code: 'invalid-enclosure-value',
                message: `${path} has an empty expression.`,
                path,
                suggestion: 'Provide a non-empty expression.'
            });
        }
        return;
    }
    if (!isCallableValue(value) && !isTCallableValue(value)) {
        issues.push({
            severity: 'error',
            category: 'enclosures',
            code: 'invalid-enclosure-value',
            message: `${path} has an unsupported value.`,
            path,
            suggestion: 'Use a constant or a time-only callable.'
        });
        return;
    }
    if (!callableExprOk(value)) {
        issues.push({
            severity: 'error',
            category: 'enclosures',
            code: 'invalid-enclosure-value',
            message: `${path} has an empty callable expression.`,
            path,
            suggestion: 'Provide a non-empty callable expression.'
        });
        return;
    }
    if (!argsWithin(value, ['t'])) {
        issues.push({
            severity: 'error',
            category: 'enclosures',
            code: 'enclosed-value-space-time',
            message: `${path} is a scalar enclosure value and cannot also depend on space or time.`,
            path,
            suggestion: 'Use a constant or a time-only callable.'
        });
        return;
    }
    if (isTCallableValue(value) && containsSpatialOrThermalVariable((value as FestimTCallableValue).expr)) {
        issues.push({
            severity: 'error',
            category: 'enclosures',
            code: 'enclosed-value-space-time',
            message: `${path} is a scalar enclosure value and cannot also depend on space or time.`,
            path,
            suggestion: 'Use a time-only expression without x or T.'
        });
    }
}

/** All gas species owned by an enclosure (inline species plus top-level ids). */
function resolveEnclosureSpecies(state: FestimState, enclosure: FestimEnclosure): FestimGasSpecies[] {
    const collected: FestimGasSpecies[] = [];
    if (Array.isArray(enclosure.species)) {
        for (const entry of enclosure.species) {
            collected.push(entry);
        }
    }
    if (Array.isArray(enclosure.speciesIds) && Array.isArray(state.gasSpecies)) {
        for (const speciesId of enclosure.speciesIds) {
            const match = (state.gasSpecies ?? []).find((entry) => entry.id === speciesId);
            if (match !== undefined && !collected.some((entry) => entry.id === match.id)) {
                collected.push(match);
            }
        }
    }
    return collected;
}

/** Whether a gas-species reference on a boundary condition points at a given gas species. */
function gasSpeciesRefMatches(
    reference: unknown,
    species: FestimGasSpecies,
    topLevel: FestimGasSpecies[] | undefined,
    inline: FestimGasSpecies[]
): boolean {
    if (!isGasSpeciesPressure(reference)) {
        return false;
    }
    const record = reference as FestimGasSpeciesPressure;
    if (typeof record.speciesId === 'number') {
        if (record.speciesId === species.id) {
            return true;
        }
        const target =
            (topLevel ?? []).find((entry) => entry.id === record.speciesId) ?? inline.find((entry) => entry.id === record.speciesId);
        if (target !== undefined && target.name === species.name) {
            return true;
        }
    }
    if (typeof record.name === 'string' && record.name.trim().length > 0) {
        return record.name === species.name;
    }
    return false;
}

/** Whether a steady-state gas species pressure is determined by its own balance. */
function isSteadyPressureDetermined(
    state: FestimState,
    enclosure: FestimEnclosure,
    species: FestimGasSpecies,
    surfaceIds: number[]
): boolean {
    const topLevel = state.gasSpecies ?? [];
    const inline = enclosure.species ?? [];
    for (const opening of enclosure.openings ?? []) {
        const applies =
            opening.speciesIds === undefined ||
            opening.speciesIds.length === 0 ||
            opening.speciesIds.includes(species.id) ||
            topLevel.some((entry) => entry.name === species.name && opening.speciesIds?.includes(entry.id));
        if (!applies) {
            continue;
        }
        if (opening.kind === 'pump' || opening.kind === 'reservoir' || opening.kind === 'enclosure-connection') {
            return true;
        }
    }
    for (const bc of state.boundaryConditions ?? []) {
        const bcSurface = bc.surfaceId ?? bc.subdomainId;
        if (bcSurface === undefined || !surfaceIds.includes(bcSurface)) {
            continue;
        }
        if ((bc.kind === 'henry' || bc.kind === 'sievert') && gasSpeciesRefMatches(valueField(bc, 'pressure'), species, topLevel, inline)) {
            return true;
        }
        if (
            bc.kind === 'surface-reaction' &&
            gasSpeciesRefMatches(valueField(bc, 'gasPressure', 'gas_pressure'), species, topLevel, inline)
        ) {
            return true;
        }
    }
    return false;
}

/** Validate gas species (top-level collection and inline enclosure species). */
function validateGasSpeciesEntries(state: FestimState, issues: FestimValidationIssue[]): void {
    const validateOne = (entry: FestimGasSpecies, path: string): void => {
        if (typeof entry.name !== 'string' || entry.name.trim().length === 0) {
            issues.push({
                severity: 'error',
                category: 'enclosures',
                code: 'missing-gas-species-name',
                message: `Gas species ${path} is missing a name.`,
                path,
                suggestion: 'Provide a unique gas-species name.'
            });
        }
        if (entry.initialPressure !== undefined && (!isFiniteNumber(entry.initialPressure) || (entry.initialPressure as number) < 0)) {
            issues.push({
                severity: 'error',
                category: 'enclosures',
                code: 'invalid-initial-pressure',
                message: `Gas species ${path} has an invalid initial pressure.`,
                path: `${path}.initialPressure`,
                suggestion: 'Use a non-negative initial pressure in Pa.'
            });
        }
    };
    if (Array.isArray(state.gasSpecies)) {
        checkDuplicateNames(state.gasSpecies, 'gasSpecies', 'enclosures', issues);
        for (const entry of state.gasSpecies) {
            validateOne(entry, `gasSpecies.${entry.id ?? '?'}`);
        }
    }
    for (const enclosure of state.enclosures ?? []) {
        if (Array.isArray(enclosure.species)) {
            for (const entry of enclosure.species) {
                validateOne(entry, `enclosures.${enclosure.id ?? '?'}.species.${entry.id ?? '?'}`);
            }
        }
    }
}

/** Validate enclosures (volume, species, surfaces, openings, gating, steady-determined guard). */
function validateEnclosureEntries(state: FestimState, issues: FestimValidationIssue[]): void {
    const enclosures = state.enclosures ?? [];
    if (enclosures.length === 0) {
        return;
    }
    if (state.runtimeCapabilities?.hasRealFunctionSpace === false) {
        issues.push({
            severity: 'error',
            category: 'enclosures',
            code: 'dolfinx-enclosure-unsupported',
            message:
                'Gas enclosures require dolfinx >= 0.11 (found unsupported). Enclosure pressures are solved in a real function space, which is not implemented in older versions of dolfinx.',
            path: 'enclosures',
            suggestion: 'Upgrade dolfinx, or remove the enclosures from the model.'
        });
    }
    const { surfaceIds } = idSets(state);
    const claimed = new Map<string, string>();
    const mesh = Array.isArray(state.mesh) && state.mesh[0] !== undefined ? state.mesh[0] : undefined;
    const coordinateSystem = mesh?.coordinateSystem ?? 'cartesian';
    const meshDimension = mesh?.meshDimension ?? (mesh?.kind === 'mesh1d' ? 1 : 1);
    const missingExtent = (() => {
        if (coordinateSystem === 'cartesian' && meshDimension === 1) {
            return 'area (m2) of the surface';
        }
        if (coordinateSystem === 'cartesian' && meshDimension === 2) {
            return 'out-of-plane depth (m) of the model';
        }
        if (coordinateSystem === 'cylindrical' && meshDimension === 1) {
            return 'axial length (m) of the cylinder';
        }
        return undefined;
    })();
    for (const enclosure of enclosures) {
        const enclosurePath = `enclosures.${enclosure.id ?? '?'}`;
        const volume = numericField(enclosure, 'volume');
        if (volume === undefined || !isFiniteNumber(volume) || volume <= 0) {
            issues.push({
                severity: 'error',
                category: 'enclosures',
                code: 'invalid-enclosure-volume',
                message: `Enclosure volume must be positive, got ${volume ?? '?'}`,
                path: `${enclosurePath}.volume`,
                suggestion: 'Use a positive enclosure volume in m^3.'
            });
        }
        const species = resolveEnclosureSpecies(state, enclosure);
        if (species.length === 0) {
            issues.push({
                severity: 'error',
                category: 'enclosures',
                code: 'missing-gas-species',
                message: `Enclosure ${enclosurePath} must have at least one GasSpecies.`,
                path: enclosurePath,
                suggestion: 'Add at least one gas species to the enclosure.'
            });
        }
        for (const entry of species) {
            const key = String(entry.id);
            const prior = claimed.get(key);
            if (prior !== undefined && prior !== enclosurePath) {
                issues.push({
                    severity: 'error',
                    category: 'enclosures',
                    code: 'gas-species-shared',
                    message: `GasSpecies ${entry.name ?? key} belongs to more than one enclosure (${prior}, ${enclosurePath}). A GasSpecies has a single partial pressure and can live in only one enclosure.`,
                    path: enclosurePath,
                    suggestion: 'Create a separate GasSpecies for each enclosure.'
                });
            } else {
                claimed.set(key, enclosurePath);
            }
        }
        validateEnclosureScalar(valueField(enclosure, 'temperature'), `${enclosurePath}.temperature`, issues);
        const temperatureValue = valueField(enclosure, 'temperature');
        if (typeof temperatureValue === 'number' && isFiniteNumber(temperatureValue) && temperatureValue <= 0) {
            issues.push({
                severity: 'error',
                category: 'enclosures',
                code: 'invalid-enclosure-temperature',
                message: `${enclosurePath}.temperature has an invalid temperature.`,
                path: `${enclosurePath}.temperature`,
                suggestion: 'Use a positive gas temperature in K.'
            });
        }
        const gasConstant = valueField(enclosure, 'gasConstant', 'gas_constant');
        if (gasConstant !== undefined && gasConstant !== 'k_B_SI' && gasConstant !== 'R') {
            issues.push({
                severity: 'error',
                category: 'enclosures',
                code: 'invalid-gas-constant',
                message: `Enclosure ${enclosurePath} has an unsupported gas constant '${String(gasConstant)}'.`,
                path: `${enclosurePath}.gasConstant`,
                suggestion: 'Use k_B_SI for particles/m^3 or R for mol/m^3.'
            });
        }
        const dictSurfaces: Array<{ surfaceId: number; area: number }> = [];
        if (Array.isArray(enclosure.surfaces)) {
            for (const entry of enclosure.surfaces) {
                const surfaceId = entry.surfaceId ?? (valueField(entry, 'surfaceId', 'surface_id', 'surface', 'id') as number | undefined);
                const area = numericField(entry, 'area');
                if (typeof surfaceId === 'number' && typeof area === 'number') {
                    dictSurfaces.push({ surfaceId, area });
                }
            }
        }
        if (enclosure.surfaceAreas !== undefined && isRecordValue(enclosure.surfaceAreas)) {
            for (const [key, area] of Object.entries(enclosure.surfaceAreas)) {
                const surfaceId = Number(key);
                if (Number.isInteger(surfaceId) && typeof area === 'number') {
                    dictSurfaces.push({ surfaceId, area });
                }
            }
        }
        const listSurfaceIds: number[] = [];
        if (Array.isArray(enclosure.surfaceIds)) {
            for (const surfaceId of enclosure.surfaceIds) {
                if (Number.isInteger(surfaceId)) {
                    listSurfaceIds.push(surfaceId);
                }
            }
        }
        if (Array.isArray(enclosure.surfaces)) {
            for (const entry of enclosure.surfaces) {
                const surfaceId = entry.surfaceId ?? (valueField(entry, 'surfaceId', 'surface_id', 'surface', 'id') as number | undefined);
                if (
                    Number.isInteger(surfaceId) &&
                    numericField(entry, 'area') === undefined &&
                    dictSurfaces.some((item) => item.surfaceId === surfaceId) === false
                ) {
                    listSurfaceIds.push(surfaceId);
                }
            }
        }
        const allSurfaceIds = [...new Set([...listSurfaceIds, ...dictSurfaces.map((entry) => entry.surfaceId)])];
        for (const surfaceId of allSurfaceIds) {
            if (!surfaceIds.has(surfaceId)) {
                issues.push({
                    severity: 'error',
                    category: 'enclosures',
                    code: 'unknown-contact-surface',
                    message: `Surface ${surfaceId} of Enclosure ${enclosure.id ?? '?'} is not in the subdomains of the model.`,
                    path: enclosurePath,
                    suggestion: 'Pick a defined surface subdomain as a contact surface.'
                });
            }
        }
        for (const entry of dictSurfaces) {
            if (!isFiniteNumber(entry.area) || entry.area <= 0) {
                issues.push({
                    severity: 'error',
                    category: 'enclosures',
                    code: 'invalid-surface-area',
                    message: `The area of surface ${entry.surfaceId} must be positive, got ${String(entry.area)}.`,
                    path: enclosurePath,
                    suggestion: 'Give a positive area or missing extent for each contact surface.'
                });
            }
        }
        if (allSurfaceIds.length > 0 && dictSurfaces.length === 0 && missingExtent !== undefined) {
            issues.push({
                severity: 'error',
                category: 'enclosures',
                code: 'missing-surface-areas',
                message: `Enclosure ${enclosure.id ?? '?'} is attached to surfaces on a ${meshDimension}D ${coordinateSystem} mesh, so the areas of those surfaces cannot be taken from the mesh and must be given: pass surfaces as a dict mapping each surface to the ${missingExtent}, eg. surfaces={my_surface: 1e-4}.`,
                path: enclosurePath,
                suggestion: 'Pass contact surfaces as a dict mapping each surface to its area or missing extent.'
            });
        }
        for (const opening of enclosure.openings ?? []) {
            validateOpening(state, enclosure, opening, enclosurePath, issues);
        }
        if (state.settings?.transient === false) {
            for (const entry of species) {
                if (!isSteadyPressureDetermined(state, enclosure, entry, allSurfaceIds)) {
                    issues.push({
                        severity: 'error',
                        category: 'enclosures',
                        code: 'undetermined-pressure',
                        message: `The pressure of ${entry.name ?? String(entry.id)} in Enclosure ${enclosure.id ?? '?'} is undetermined: it does not appear in its own mass balance, so the problem has no unique solution. This happens in steady state when nothing in the balance depends on the pressure.`,
                        path: enclosurePath,
                        suggestion:
                            'Give the enclosure a surface with a SurfaceReactionBC coupled to this species, or a pressure-dependent opening (Pump, Reservoir or EnclosureConnection), or run a transient simulation.'
                    });
                }
            }
        }
    }
    const allSpecies = (state.gasSpecies ?? []).concat(
        enclosures.flatMap((entry) =>
            (entry.species ?? []).filter((species) => !(state.gasSpecies ?? []).some((top) => top.id === species.id))
        )
    );
    const names = new Set<string>();
    for (const entry of allSpecies) {
        const name = typeof entry.name === 'string' ? entry.name.trim() : '';
        if (name.length === 0) {
            continue;
        }
        if (names.has(name)) {
            issues.push({
                severity: 'error',
                category: 'enclosures',
                code: 'duplicate-gas-species-name',
                message: `Duplicate gas-species name '${name}'.`,
                path: 'gasSpecies',
                suggestion: 'Make gas-species names unique.'
            });
        } else {
            names.add(name);
        }
    }
}

/** Validate one enclosure opening (scalar values are constants or time-only callables). */
function validateOpening(
    state: FestimState,
    enclosure: FestimEnclosure,
    opening: FestimOpening,
    enclosurePath: string,
    issues: FestimValidationIssue[]
): void {
    const openingPath = `${enclosurePath}.openings`;
    void state;
    void enclosure;
    if (
        opening.kind !== 'pump' &&
        opening.kind !== 'reservoir' &&
        opening.kind !== 'prescribed-flow-rate' &&
        opening.kind !== 'enclosure-connection'
    ) {
        issues.push({
            severity: 'error',
            category: 'enclosures',
            code: 'invalid-opening-kind',
            message: `Opening in ${enclosurePath} uses kind '${String((opening as FestimOpening).kind)}'.`,
            path: openingPath,
            suggestion: 'Use pump, reservoir, prescribed-flow-rate, or enclosure-connection.'
        });
        return;
    }
    if (opening.kind === 'pump') {
        validateEnclosureScalar(valueField(opening, 'pumpingSpeed', 'pumping_speed'), `${openingPath}.pumpingSpeed`, issues);
    } else if (opening.kind === 'reservoir') {
        validateEnclosureScalar(valueField(opening, 'conductance'), `${openingPath}.conductance`, issues);
        validateEnclosureScalar(valueField(opening, 'pressure'), `${openingPath}.pressure`, issues);
    } else if (opening.kind === 'prescribed-flow-rate') {
        validateEnclosureScalar(valueField(opening, 'flowRate', 'flow_rate'), `${openingPath}.flowRate`, issues);
    } else if (opening.kind === 'enclosure-connection') {
        validateEnclosureScalar(valueField(opening, 'conductance'), `${openingPath}.conductance`, issues);
        const connectionSpecies = opening.speciesIds ?? [];
        if (connectionSpecies.length !== 2) {
            issues.push({
                severity: 'error',
                category: 'enclosures',
                code: 'invalid-enclosure-connection',
                message: `EnclosureConnection needs exactly two gas species, one in each connected enclosure, eg. species=(H2_a, H2_b)`,
                path: openingPath,
                suggestion: 'Connect exactly two gas species from two different enclosures.'
            });
        }
    }
}

/** Refuse not-yet-supported physics sections rather than emitting invalid Python. */
function validateUnsupportedSections(state: FestimState, issues: FestimValidationIssue[]): void {
    if (Array.isArray(state.interfaces)) {
        for (const entry of state.interfaces) {
            const entryPath = `interfaces.${entry.id ?? '?'}`;
            if (!Array.isArray(entry.subdomains) || entry.subdomains.length !== 2) {
                issues.push({
                    severity: 'error',
                    category: 'interfaces',
                    code: 'invalid-interface-subdomains',
                    message: `Interface ${entry.id ?? '?'} must couple exactly two subdomains.`,
                    path: entryPath,
                    suggestion: 'Select the first and second coupled volume subdomains.'
                });
            } else if (entry.subdomains[0] === entry.subdomains[1]) {
                issues.push({
                    severity: 'error',
                    category: 'interfaces',
                    code: 'invalid-interface-subdomains',
                    message: `Interface ${entry.id ?? '?'} must couple two distinct subdomains.`,
                    path: entryPath,
                    suggestion: 'Select two different volume subdomains.'
                });
            }
            if (entry.method !== undefined && entry.method !== 'penalty' && entry.method !== 'nitsche') {
                issues.push({
                    severity: 'error',
                    category: 'interfaces',
                    code: 'invalid-interface-method',
                    message: `Interface ${entry.id ?? '?'} method must be 'penalty' or 'nitsche'.`,
                    path: entryPath,
                    suggestion: 'Choose the penalty or Nitsche enforcement method.'
                });
            }
            const isReaction = entry.mode === 'reaction' || entry.kPlus !== undefined || entry.kMinus !== undefined;
            if (isReaction) {
                if (entry.kPlus === undefined || entry.kMinus === undefined) {
                    issues.push({
                        severity: 'error',
                        category: 'interfaces',
                        code: 'missing-interface-rates',
                        message: `InterfaceReaction ${entry.id ?? '?'} requires kPlus and kMinus.`,
                        path: entryPath,
                        suggestion: 'Provide the forward and backward rate constants.'
                    });
                } else if (entry.kPlus < 0 || entry.kMinus < 0) {
                    issues.push({
                        severity: 'error',
                        category: 'interfaces',
                        code: 'negative-interface-rate',
                        message: `InterfaceReaction ${entry.id ?? '?'} rates must be non-negative.`,
                        path: entryPath,
                        suggestion: 'Use non-negative rate constants (see detailed balance).'
                    });
                } else {
                    issues.push({
                        severity: 'warning',
                        category: 'interfaces',
                        code: 'detailed-balance-check',
                        message: `InterfaceReaction ${entry.id ?? '?'} rates must satisfy detailed balance with the two solubilities (K = K_1 / K_0 first-order; K = K_H / K_S² for Sievert-Henry recombination — see interfaces.rst).`,
                        path: entryPath,
                        suggestion: 'Check kPlus/kMinus against K_H/K_S² (Sievert-Henry) or K_1/K_0 (first-order).'
                    });
                }
                if (Array.isArray(entry.reactants) && entry.reactants.length === 0) {
                    issues.push({
                        severity: 'error',
                        category: 'interfaces',
                        code: 'missing-interface-reactants',
                        message: `InterfaceReaction ${entry.id ?? '?'} must list at least one reactant.`,
                        path: entryPath,
                        suggestion: 'Select the reactant species on the first subdomain.'
                    });
                }
            }
        }
    }
}

/**
 * Validate the optional display-unit preference. Unknown enum values are
 * rejected with a fix suggestion; the stored SI/canonical numbers are never
 * inspected or changed here.
 */
function validateDisplayUnits(state: FestimState, issues: FestimValidationIssue[]): void {
    const raw = (state as unknown as Record<string, unknown>).displayUnits;
    if (raw === undefined) {
        return;
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        issues.push({
            severity: 'error',
            category: 'settings',
            code: 'invalid-display-units',
            message: 'displayUnits must be an object of unit preferences.',
            path: 'displayUnits',
            suggestion: 'Remove the field for canonical units, or set length/concentration/energy/pressure/time to supported values.'
        });
        return;
    }
    const values = raw as Record<string, unknown>;
    for (const key of Object.keys(FESTIM_DISPLAY_UNIT_CHOICES) as Array<keyof typeof FESTIM_DISPLAY_UNIT_CHOICES>) {
        const value = values[key];
        if (value === undefined) {
            continue;
        }
        const choices = FESTIM_DISPLAY_UNIT_CHOICES[key] as readonly string[];
        if (typeof value !== 'string' || !choices.includes(value)) {
            issues.push({
                severity: 'error',
                category: 'settings',
                code: 'invalid-display-units',
                message: `displayUnits.${key} has an unsupported unit '${String(value)}'.`,
                path: `displayUnits.${key}`,
                suggestion: `Use one of ${choices.join(', ')}, or remove the field for the canonical unit.`
            });
        }
    }
}

/**
 * Validate the structural shape of a {@link FestimState}.
 *
 * Checks state presence, collection shape, settings sanity, and `id != 0`
 * uniqueness. Full physics validation (constructor/setter error strings,
 * coupled-problem rules) lives in the backend validator and is mirrored
 * here as severity-coded findings with cause and fix.
 *
 * @param state - State to validate.
 * @returns Validation result with error/warning/info findings.
 */
export function validateFestimState(state: FestimState): FestimValidationResult {
    const issues: FestimValidationIssue[] = [];

    if (!state || typeof state !== 'object') {
        return toValidationResult([
            {
                severity: 'error',
                category: 'general',
                code: 'invalid-state',
                message: 'State is missing or is not an object.',
                suggestion: 'Open a valid .nuke-festim project.'
            }
        ]);
    }

    const collections: Array<[string, unknown]> = [
        ['mesh', state.mesh],
        ['subdomains', state.subdomains],
        ['materials', state.materials],
        ['species', state.species],
        ['reactions', state.reactions],
        ['sources', state.sources],
        ['initialConditions', state.initialConditions],
        ['boundaryConditions', state.boundaryConditions],
        ['temperature', state.temperature],
        ['exports', state.exports],
        ['enclosures', state.enclosures],
        ['interfaces', state.interfaces],
        ['driftTerms', state.driftTerms],
        ['heatProblem', state.heatProblem],
        ['coupledProblem', state.coupledProblem]
    ];
    for (const [name, value] of collections) {
        if (!Array.isArray(value)) {
            issues.push({
                severity: 'error',
                category: 'general',
                code: 'invalid-collection',
                message: `Section '${name}' must be an array.`,
                path: name,
                suggestion: 'Repair the project file or reset the section.'
            });
        }
    }

    if (Array.isArray(state.mesh)) {
        checkIds(state.mesh, 'mesh', 'mesh', issues);
    }
    if (Array.isArray(state.subdomains)) {
        checkIds(
            state.subdomains.filter((entry) => entry.kind === 'volume'),
            'subdomains.volume',
            'subdomains',
            issues
        );
        checkIds(
            state.subdomains.filter((entry) => entry.kind === 'surface'),
            'subdomains.surface',
            'subdomains',
            issues
        );
    }
    if (Array.isArray(state.materials)) {
        checkIds(state.materials, 'materials', 'materials', issues);
    }
    if (Array.isArray(state.species)) {
        checkIds(state.species, 'species', 'species', issues);
    }
    if (state.implicitSpecies !== undefined) {
        if (!Array.isArray(state.implicitSpecies)) {
            issues.push({
                severity: 'error',
                category: 'general',
                code: 'invalid-collection',
                message: `Section 'implicitSpecies' must be an array.`,
                path: 'implicitSpecies',
                suggestion: 'Repair the project file or reset the section.'
            });
        } else {
            checkIds(state.implicitSpecies, 'implicitSpecies', 'implicitSpecies', issues);
        }
    }
    if (state.traps !== undefined) {
        if (!Array.isArray(state.traps)) {
            issues.push({
                severity: 'error',
                category: 'general',
                code: 'invalid-collection',
                message: `Section 'traps' must be an array.`,
                path: 'traps',
                suggestion: 'Repair the project file or reset the section.'
            });
        } else {
            checkIds(state.traps, 'traps', 'traps', issues);
        }
    }
    if (Array.isArray(state.reactions)) {
        checkIds(state.reactions, 'reactions', 'reactions', issues);
    }
    if (Array.isArray(state.sources)) {
        checkIds(state.sources, 'sources', 'sources', issues);
    }
    if (Array.isArray(state.initialConditions)) {
        checkIds(state.initialConditions, 'initialConditions', 'initialConditions', issues);
    }
    if (Array.isArray(state.boundaryConditions)) {
        checkIds(state.boundaryConditions, 'boundaryConditions', 'boundaryConditions', issues);
    }
    if (Array.isArray(state.exports)) {
        checkIds(state.exports, 'exports', 'exports', issues);
    }
    if (Array.isArray(state.enclosures)) {
        checkIds(state.enclosures, 'enclosures', 'enclosures', issues);
    }
    if (state.gasSpecies !== undefined) {
        if (!Array.isArray(state.gasSpecies)) {
            issues.push({
                severity: 'error',
                category: 'general',
                code: 'invalid-collection',
                message: `Section 'gasSpecies' must be an array.`,
                path: 'gasSpecies',
                suggestion: 'Repair the project file or reset the section.'
            });
        } else {
            checkIds(state.gasSpecies, 'gasSpecies', 'enclosures', issues);
        }
    }
    if (state.discontinuousProblem !== undefined) {
        if (!Array.isArray(state.discontinuousProblem)) {
            issues.push({
                severity: 'error',
                category: 'general',
                code: 'invalid-collection',
                message: `Section 'discontinuousProblem' must be an array.`,
                path: 'discontinuousProblem',
                suggestion: 'Repair the project file or reset the section.'
            });
        } else {
            checkIds(state.discontinuousProblem, 'discontinuousProblem', 'general', issues);
        }
    }
    const rawProblemKind = (state as unknown as Record<string, unknown>)['problemKind'];
    const problemKind = readProblemKind(state);
    if (rawProblemKind !== undefined && problemKind !== 'continuous' && problemKind !== 'discontinuous' && problemKind !== 'changevar') {
        issues.push({
            severity: 'error',
            category: 'general',
            code: 'invalid-problem-kind',
            message: `Unknown problem kind '${String(rawProblemKind)}'.`,
            path: 'problemKind',
            suggestion: 'Use continuous or discontinuous.'
        });
    }
    if (Array.isArray(state.interfaces)) {
        checkIds(state.interfaces, 'interfaces', 'interfaces', issues);
    }
    if (Array.isArray(state.driftTerms)) {
        checkIds(state.driftTerms, 'driftTerms', 'driftTerms', issues);
    }
    if (state.advectionTerms !== undefined) {
        if (!Array.isArray(state.advectionTerms)) {
            issues.push({
                severity: 'error',
                category: 'general',
                code: 'invalid-collection',
                message: `Section 'advectionTerms' must be an array.`,
                path: 'advectionTerms',
                suggestion: 'Repair the project file or reset the deprecated section.'
            });
        } else if (state.advectionTerms.length > 0) {
            checkIds(state.advectionTerms, 'advectionTerms', 'driftTerms', issues);
        }
    }
    if (Array.isArray(state.heatProblem)) {
        checkIds(state.heatProblem, 'heatProblem', 'heatProblem', issues);
    }
    if (Array.isArray(state.coupledProblem)) {
        checkIds(state.coupledProblem, 'coupledProblem', 'coupledProblem', issues);
    }

    const settings = state.settings;
    if (!settings || typeof settings !== 'object') {
        issues.push({
            severity: 'error',
            category: 'settings',
            code: 'missing-settings',
            message: 'Solver settings are missing.',
            path: 'settings',
            suggestion: 'Reset the project to defaults.'
        });
    } else {
        if (typeof settings.atol !== 'number' && !isTCallableValue(settings.atol)) {
            issues.push({
                severity: 'error',
                category: 'settings',
                code: 'invalid-atol',
                message: 'atol must be a positive number or a time-only callable.',
                path: 'settings.atol',
                suggestion: 'Use a positive absolute tolerance or a `{ kind: tCallable, expr }` descriptor.'
            });
        } else {
            validateToleranceValue(settings.atol, 'settings.atol', 'invalid-atol', issues);
        }
        if (typeof settings.rtol !== 'number' && !isTCallableValue(settings.rtol)) {
            issues.push({
                severity: 'error',
                category: 'settings',
                code: 'invalid-rtol',
                message: 'rtol must be a positive number or a time-only callable.',
                path: 'settings.rtol',
                suggestion: 'Use a positive relative tolerance or a `{ kind: tCallable, expr }` descriptor.'
            });
        } else {
            validateToleranceValue(settings.rtol, 'settings.rtol', 'invalid-rtol', issues);
        }
        if (settings.exportTimeAtol !== undefined) {
            if (!isFiniteNumber(settings.exportTimeAtol) || settings.exportTimeAtol < 0) {
                issues.push({
                    severity: 'error',
                    category: 'settings',
                    code: 'invalid-export-time-atol',
                    message: 'exportTimeAtol must be a finite number >= 0.',
                    path: 'settings.exportTimeAtol',
                    suggestion: 'Use the default 0 for long runs, where a relative window can fire exports early.'
                });
            }
        }
        if (settings.exportTimeRtol !== undefined) {
            if (!isFiniteNumber(settings.exportTimeRtol) || settings.exportTimeRtol < 0) {
                issues.push({
                    severity: 'error',
                    category: 'settings',
                    code: 'invalid-export-time-rtol',
                    message: 'exportTimeRtol must be a finite number >= 0.',
                    path: 'settings.exportTimeRtol',
                    suggestion: 'Use a non-negative relative tolerance (1e-5 by default).'
                });
            }
        }
        if (!Number.isInteger(settings.maxIterations) || settings.maxIterations < 1) {
            issues.push({
                severity: 'error',
                category: 'settings',
                code: 'invalid-max-iterations',
                message: 'maxIterations must be an integer >= 1.',
                path: 'settings.maxIterations',
                suggestion: 'Use a positive iteration budget.'
            });
        }
        if (!Number.isInteger(settings.elementDegree) || settings.elementDegree < 1) {
            issues.push({
                severity: 'error',
                category: 'settings',
                code: 'invalid-element-degree',
                message: 'elementDegree must be an integer >= 1.',
                path: 'settings.elementDegree',
                suggestion: 'Use a positive element degree.'
            });
        }
        if (settings.convergenceCriterion !== 'residual' && settings.convergenceCriterion !== 'incremental') {
            issues.push({
                severity: 'error',
                category: 'settings',
                code: 'invalid-convergence-criterion',
                message: 'convergenceCriterion must be residual or incremental.',
                path: 'settings.convergenceCriterion',
                suggestion: 'Pick a supported convergence criterion.'
            });
        }
        if (settings.transient && (typeof settings.finalTime !== 'number' || settings.finalTime <= 0)) {
            issues.push({
                severity: 'error',
                category: 'settings',
                code: 'missing-final-time',
                message: 'A transient problem requires a positive finalTime.',
                path: 'settings.finalTime',
                suggestion: 'Set the simulation end time.'
            });
        }
        if (settings.elementImmobile !== undefined) {
            if (normalizeElementImmobile(settings.elementImmobile) === undefined) {
                issues.push({
                    severity: 'error',
                    category: 'settings',
                    code: 'invalid-element-immobile',
                    message: 'elementImmobile must be DG, CG, or P.',
                    path: 'settings.elementImmobile',
                    suggestion: 'Pick a supported immobile element.'
                });
            }
        }
        if (settings.petscOptions !== undefined) {
            const petscOptions = settings.petscOptions as unknown;
            if (typeof petscOptions !== 'object' || petscOptions === null || Array.isArray(petscOptions)) {
                issues.push({
                    severity: 'error',
                    category: 'settings',
                    code: 'invalid-petsc-options',
                    message: 'petscOptions must be an object of string, number, or boolean values.',
                    path: 'settings.petscOptions',
                    suggestion: 'Provide a curated PETSc options object or an empty object for defaults.'
                });
            } else {
                for (const [key, value] of Object.entries(petscOptions as Record<string, unknown>)) {
                    if (FESTIM_PETSC_SNES_KEYS.has(key)) {
                        issues.push({
                            severity: 'error',
                            category: 'settings',
                            code: 'snes-option-from-settings',
                            message: `'${key}' is always taken from Settings and cannot be set in petscOptions.`,
                            path: `settings.petscOptions.${key}`,
                            suggestion: 'Remove the SNES key; set atol, rtol, or maxIterations instead.'
                        });
                    } else if (typeof value !== 'string' && typeof value !== 'boolean' && !isFiniteNumber(value)) {
                        issues.push({
                            severity: 'error',
                            category: 'settings',
                            code: 'invalid-petsc-options',
                            message: `PETSc option '${key}' must be a string, number, or boolean.`,
                            path: `settings.petscOptions.${key}`,
                            suggestion: 'Use a string, number, or boolean value for PETSc options.'
                        });
                    }
                }
            }
        }
        if (settings.showProgressBar !== undefined && typeof (settings as FestimSettings).showProgressBar !== 'boolean') {
            issues.push({
                severity: 'error',
                category: 'settings',
                code: 'invalid-show-progress-bar',
                message: 'showProgressBar must be a boolean.',
                path: 'settings.showProgressBar',
                suggestion: 'Set showProgressBar to true or false.'
            });
        }
        for (const key of Object.keys(settings as unknown as Record<string, unknown>)) {
            if (/openmc/i.test(key) || /^tally/i.test(key)) {
                issues.push({
                    severity: 'error',
                    category: 'settings',
                    code: 'unsupported-handoff-field',
                    message: `Settings field '${key}' is not part of the FESTIM solver settings.`,
                    path: `settings.${key}`,
                    suggestion: 'Remove the field; neutronics handoff values arrive as sources, not as settings.'
                });
            }
        }
        if ((settings as FestimSettings).logLevel !== undefined) {
            const logLevel = (settings as FestimSettings).logLevel as string | undefined;
            if (logLevel !== 'INFO' && logLevel !== 'DEBUG') {
                issues.push({
                    severity: 'error',
                    category: 'settings',
                    code: 'invalid-log-level',
                    message: 'logLevel must be INFO or DEBUG.',
                    path: 'settings.logLevel',
                    suggestion: 'Pick INFO for normal runs or DEBUG for solver troubleshooting.'
                });
            }
        }
        if (!settings.stepsize || typeof settings.stepsize.initialValue !== 'number' || settings.stepsize.initialValue <= 0) {
            issues.push({
                severity: 'error',
                category: 'settings',
                code: 'invalid-stepsize',
                message: 'stepsize.initialValue must be positive.',
                path: 'settings.stepsize.initialValue',
                suggestion: 'Set a positive initial timestep.'
            });
        } else {
            validateStepsize(settings.stepsize, issues);
        }
        if (settings.stepsize?.milestoneTolerance !== undefined) {
            if (!isFiniteNumber(settings.stepsize.milestoneTolerance) || settings.stepsize.milestoneTolerance <= 0) {
                issues.push({
                    severity: 'error',
                    category: 'settings',
                    code: 'invalid-milestone-tolerance',
                    message: 'stepsize.milestoneTolerance must be a finite number > 0.',
                    path: 'settings.stepsize.milestoneTolerance',
                    suggestion: 'Use the default 1e-5; tighten it when the solver must land exactly on export times.'
                });
            }
        }
    }
    if (state.run !== undefined) {
        validateRunConfig(state.run, issues);
    }
    if (state.runHistory !== undefined) {
        validateRunHistory(state.runHistory, issues);
    }

    for (const section of ['mesh', 'temperature', 'heatProblem', 'coupledProblem', 'discontinuousProblem'] as const) {
        const entries = (state as unknown as Record<string, unknown>)[section] as Array<unknown> | undefined;
        if (Array.isArray(entries) && entries.length > 1) {
            issues.push({
                severity: 'error',
                category: section === 'discontinuousProblem' ? 'general' : section,
                code: 'too-many-entries',
                message: `Section '${section}' holds at most one entry.`,
                path: section,
                suggestion: 'Keep the single definition or move the extra entries elsewhere.'
            });
        }
    }

    validateCadSource(state, issues);
    validateDisplayUnits(state, issues);
    validateMeshEntries(state, issues);
    validateSubdomainEntries(state, issues);
    validateBordersTiling(state, issues);
    validateRegionLinks(state, issues);
    validateMaterialEntries(state, issues);
    validateCfdImportEntries(state, issues);
    validateMaterialDiffusivityOverrides(state, issues);
    validateSpeciesEntries(state, issues);
    validateImplicitSpeciesEntries(state, issues);
    validateProblemSelection(state, issues);
    validateTrapEntries(state, issues);
    validateReactionEntries(state, issues);
    validateSourceEntries(state, issues);
    validateInitialConditionEntries(state, issues);
    validateBoundaryConditionEntries(state, issues);
    validateTemperatureEntries(state, issues);
    validateDriftTerms(state, issues);
    validateCheckpointEntries(state, issues);
    validateExportEntries(state, issues);
    validateHeatAndCoupledEntries(state, issues);
    validateGasSpeciesEntries(state, issues);
    validateEnclosureEntries(state, issues);
    validateUnsupportedSections(state, issues);

    return toValidationResult(issues);
}

// ============================================================================
// Version
// ============================================================================

/** Current schema version (for migration support; see festim-state-migration.ts). */
export const FESTIM_STATE_SCHEMA_VERSION = '0.1.0';
