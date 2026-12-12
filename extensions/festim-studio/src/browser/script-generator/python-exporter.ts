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
 * FESTIM Python Script Generator
 *
 * Generates standalone FESTIM Python scripts (`model.py`) from the simulation
 * state. The exporter is pure (no backend call): the frontend generates the
 * script text and the backend writes it to disk.
 *
 * Codegen order is fixed: `import festim as F`, mesh, subdomains, materials,
 * species, implicit species, traps, reactions, sources, initial conditions,
 * boundary conditions, drift terms, problem, temperature (`model.temperature`),
 * settings (`F.Settings`), exports, then `model.initialise()` / `model.run()`.
 * Every generated variable name is tethered to its schema id (for example
 * `volume_1`, `material_1`). Heat-only (`heat_model.py`) and coupled
 * (`coupled_model.py`) scripts are emitted by `generateHeatModel` /
 * `generateCoupledModel`; FESTIM expands reactions internally to particle
 * sources, so the schema names the reaction and the generated Python names
 * the reaction.
 *
 * @module festim-studio/browser
 */

import type {
    FestimState,
    FestimBCValue,
    FestimCallableValue,
    FestimReaction,
    FestimLocator,
    FestimDriftTerm,
    FestimTemperatureDefinition,
    FestimCheckpointImport,
    FestimDiffusivityOverride,
    FestimExport,
    FestimGasSpecies,
    FestimOpening,
    FestimSettings
} from '../../common/festim-state-schema';
import {
    checkpointExportBackend,
    inferCheckpointBackend,
    mergeFestimMilestones,
    normalizeFestimExportTimes
} from '../../common/festim-state-schema';
import { isHeatExportKind, isHeatOnlyProject } from '../../common/state-classification';

/** Options controlling how the Python script is generated. */
export interface FestimPythonExportOptions {
    /** Include comments in generated code. */
    includeComments?: boolean;
    /** Include shebang line (`#!/usr/bin/env python3`). */
    includeShebang?: boolean;
}

/** Generation request (state plus export options). */
export interface FestimPythonExportRequest extends FestimPythonExportOptions {
    /** Complete simulation state to export. */
    state: FestimState;
}

/** Format a finite number for generated Python. */
function formatNumber(value: number): string {
    return String(value);
}

/** Whether a value is a finite number. */
function isFiniteNumberLocal(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

/** Format a string for generated Python (double-quoted). */
function formatString(value: string): string {
    return JSON.stringify(value);
}

/** Whether a value is a per-species record. */
function isRecordValue(value: unknown): boolean {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Whether a boundary-condition value is a time-only callable. */
function isTCallable(value: unknown): boolean {
    return typeof value === 'object' && value !== null && !Array.isArray(value) && (value as { kind?: unknown }).kind === 'tCallable';
}

/** Whether a value is a callable descriptor (`callable`/`spatial`/`conditional` carrying an `expr`). */
function isCallableLike(value: unknown): boolean {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return false;
    }
    const record = value as Record<string, unknown>;
    if (record['kind'] === 'tCallable' || record['kind'] === 'gasSpecies') {
        return false;
    }
    if (record['kind'] === undefined) {
        return typeof record['expr'] === 'string';
    }
    return (
        (record['kind'] === 'callable' || record['kind'] === 'spatial' || record['kind'] === 'conditional') &&
        typeof record['expr'] === 'string'
    );
}

/** Callable arguments of a descriptor (`undefined` when not a callable). */
function descriptorArgs(value: unknown): string[] | undefined {
    if (!isCallableLike(value) && !isTCallable(value)) {
        return undefined;
    }
    const record = value as unknown as Record<string, unknown>;
    if (Array.isArray(record['args'])) {
        return (record['args'] as unknown[]).filter((arg): arg is string => typeof arg === 'string');
    }
    if (isTCallable(value as FestimBCValue)) {
        return ['t'];
    }
    return undefined;
}

/**
 * Parse a constant numeric vector literal (`[0.001, 0.0]`).
 *
 * FESTIM's `VelocityField` accepts a `fem.Function` or a `callable(t)` that
 * returns one, not a bare vector; the generators turn a literal vector into a
 * function on the problem mesh. Any other expression is left to the author.
 */
function parseConstantVectorLiteral(expr: unknown): number[] | undefined {
    if (typeof expr !== 'string') {
        return undefined;
    }
    const trimmed = expr.trim();
    if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
        return undefined;
    }
    const components = trimmed
        .slice(1, -1)
        .split(',')
        .map((component) => component.trim());
    if (components.length < 2 || components.length > 3 || components.some((component) => component.length === 0)) {
        return undefined;
    }
    const values = components.map((component) => Number(component));
    return values.every((value) => Number.isFinite(value)) ? values : undefined;
}

/** Emit the shared constant-vector velocity helper (once per script). */
function constantVelocityHelperLines(): string[] {
    return [
        '# Constant vector velocity: build the fem.Function on the problem mesh',
        'def _festim_constant_velocity(dx_mesh, values):',
        '    import basix',
        '    import dolfinx.fem',
        '    import numpy as np',
        '    element = basix.ufl.element("Lagrange", dx_mesh.topology.cell_name(), 1, shape=(dx_mesh.geometry.dim,))',
        '    space = dolfinx.fem.functionspace(dx_mesh, element)',
        '    velocity = dolfinx.fem.Function(space)',
        '    velocity.interpolate(lambda x: np.array([np.full(x.shape[1], value, dtype=x.dtype) for value in values]))',
        '    return velocity'
    ];
}

/** Format a value (constant, expression string, time-only or generic callable, refused gas pressure). */
function formatValue(value: unknown, fallback = '0.0'): string {
    if (typeof value === 'number' && Number.isFinite(value)) {
        return formatNumber(value);
    }
    if (typeof value === 'string' && value.trim().length > 0) {
        return `lambda x, t, T: (${value.trim()})`;
    }
    if (isTCallable(value as FestimBCValue)) {
        const expr = (value as { expr?: unknown }).expr;
        if (typeof expr === 'string' && expr.trim().length > 0) {
            return `lambda t: (${expr.trim()})`;
        }
    }
    if (isCallableLike(value)) {
        const descriptor = value as FestimCallableValue;
        const args = descriptorArgs(value) ?? ['x', 't', 'T'];
        if (typeof descriptor.expr === 'string' && descriptor.expr.trim().length > 0) {
            return `lambda ${args.join(', ')}: (${descriptor.expr.trim()})`;
        }
    }
    if (typeof value === 'object' && value !== null && (value as Record<string, unknown>)['kind'] === 'gasSpecies') {
        return 'None  # gas-species pressure not supported';
    }
    return fallback;
}

/** Format a boundary-condition value (constant or `lambda t: ...`). */
function formatBCValue(value: FestimBCValue | undefined): string {
    return formatValue(value);
}

/** Format a thermal value (constant or `lambda T: ...`). */
function formatThermalValue(value: unknown): string {
    if (isCallableLike(value)) {
        const descriptor = value as FestimCallableValue;
        if (typeof descriptor.expr === 'string' && descriptor.expr.trim().length > 0) {
            return `lambda T: (${descriptor.expr.trim()})`;
        }
    }
    return formatValue(value);
}

/** Format a scalar enclosure value (constant or `lambda t: ...`). */
function formatScalarValue(value: unknown, fallback = '0.0'): string {
    if (typeof value === 'number' && Number.isFinite(value)) {
        return formatNumber(value);
    }
    if (typeof value === 'string' && value.trim().length > 0) {
        return `lambda t: (${value.trim()})`;
    }
    if (isTCallable(value)) {
        const expr = (value as { expr?: unknown }).expr;
        if (typeof expr === 'string' && expr.trim().length > 0) {
            return `lambda t: (${expr.trim()})`;
        }
    }
    if (isCallableLike(value)) {
        const descriptor = value as FestimCallableValue;
        if (typeof descriptor.expr === 'string' && descriptor.expr.trim().length > 0) {
            return `lambda t: (${descriptor.expr.trim()})`;
        }
    }
    return fallback;
}

/**
 * Format the curated PETSc options passthrough as a constructor argument.
 * Entries keep their authored order; unsupported values are skipped so the
 * generated script always parses. An empty body means "use FESTIM defaults".
 */
function formatPetscOptionsArgument(options: Record<string, string | number | boolean> | undefined): string | undefined {
    if (options === undefined || options === null) {
        return undefined;
    }
    const entries = Object.entries(options).filter(
        ([, value]) => typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))
    );
    if (entries.length === 0) {
        return undefined;
    }
    const body = entries
        .map(([key, value]) => {
            const formatted =
                typeof value === 'boolean'
                    ? value
                        ? 'True'
                        : 'False'
                    : typeof value === 'number'
                      ? formatNumber(value)
                      : formatString(value);
            return `${formatString(key)}: ${formatted}`;
        })
        .join(', ');
    return `petsc_options={${body}}`;
}

/** Read one numeric field tolerating camelCase and snake_case spellings. */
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

/** Read one value field tolerating camelCase and snake_case spellings. */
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
    return {
        reactants: pickIds('reactants', 'reactantIds', 'reactantId', 'reactant'),
        products: pickIds('products', 'productIds', 'productId', 'product')
    };
}

/** Normalize an export kind for tolerant comparison. */
function normalizeExportKind(kind: string): string {
    return kind.toLowerCase().replace(/[-_\s]/g, '');
}

export class FestimPythonExporter {
    /**
     * Generate the standalone FESTIM `model.py` script.
     * @param stateOrRequest - State, or a request wrapping the state and options.
     * @returns The generated Python code as a single string.
     */
    generate(stateOrRequest: FestimState | FestimPythonExportRequest): string {
        const { state, includeComments, includeShebang } = this.resolveOptions(stateOrRequest);
        if (isHeatOnlyProject(state)) {
            return this.generateHeatModel({ state, includeComments, includeShebang });
        }
        const lines: string[] = [];

        if (includeShebang) {
            lines.push('#!/usr/bin/env python3');
            lines.push('');
        }
        if (includeComments) {
            lines.push('# FESTIM project - generated model');
            lines.push(`# Project: ${state.metadata.name}`);
            lines.push('');
        }
        lines.push('import festim as F');
        if (this.needsUfl(state)) {
            lines.push('import ufl');
        }
        if (this.needsNumpy(state) || this.usesSpatialVelocity(state)) {
            lines.push('import numpy as np');
        }
        if (this.usesSpatialVelocity(state)) {
            lines.push('import basix');
            lines.push('import dolfinx.fem');
        }
        const heatHandoff = this.isHeatHandoff(state);
        if (heatHandoff) {
            lines.push('');
            if (includeComments) {
                lines.push('# Steady heat solve imported from heat_model.py (runs on import)');
            }
            lines.push('from heat_model import heat_model');
        }
        lines.push('');

        if (heatHandoff) {
            lines.push('# Mesh (shared with the steady heat solve)');
            lines.push('mesh = heat_model.mesh');
            lines.push('');
        } else {
            lines.push(...this.generateMeshCode(state, includeComments));
        }
        lines.push(...this.generateSubdomainCode(state, includeComments));
        lines.push(...this.generateMaterialCode(state, includeComments));
        lines.push(...this.generateMaterialBindingCode(state, includeComments));
        lines.push(...this.generateSpeciesCode(state, includeComments));
        lines.push(...this.generateImplicitSpeciesCode(state, includeComments));
        lines.push(...this.generateTrapCode(state, includeComments));
        lines.push(...this.generateReactionCode(state, includeComments));
        lines.push(...this.generateSourceCode(state, includeComments));
        lines.push(...this.generateInitialConditionCode(state, includeComments));
        lines.push(...this.generateBoundaryConditionCode(state, includeComments));
        lines.push(...this.generateDriftCode(state, includeComments));
        lines.push(...this.generateGasSpeciesCode(state, includeComments));
        lines.push(...this.generateEnclosureCode(state, includeComments));
        lines.push(...this.generateInterfaceCode(state, includeComments));
        lines.push(...this.generateProblemCode(state, includeComments));
        lines.push(...this.generateTemperatureCode(state, includeComments));
        if ((state.coupledProblem ?? []).length > 0) {
            if (includeComments) {
                lines.push('# Coupled transient problem: see coupled_model.py');
            }
        }
        lines.push(...this.generateSettingsCode(state, includeComments));
        lines.push(...this.generateExportCode(state, includeComments));

        if (includeComments) {
            lines.push('# Run');
        }
        lines.push('model.initialise()');
        lines.push('model.run()');
        lines.push('');

        return lines.join('\n');
    }

    /** Split the generate argument into state and export options. */
    private resolveOptions(stateOrRequest: FestimState | FestimPythonExportRequest): {
        state: FestimState;
        includeComments: boolean;
        includeShebang: boolean;
    } {
        const isRequest = (stateOrRequest as FestimPythonExportRequest).state !== undefined;
        if (isRequest) {
            const request = stateOrRequest as FestimPythonExportRequest;
            return {
                state: request.state,
                includeComments: request.includeComments ?? true,
                includeShebang: request.includeShebang ?? true
            };
        }
        return { state: stateOrRequest as FestimState, includeComments: true, includeShebang: true };
    }

    /** Variable name for a volume subdomain (schema id). */
    private volumeVar(id: number): string {
        return `volume_${id}`;
    }

    /** Variable name for a surface subdomain (schema id). */
    private surfaceVar(id: number): string {
        return `surface_${id}`;
    }

    /** Variable name for a material (schema id). */
    private materialVar(id: number): string {
        return `material_${id}`;
    }

    /** Variable name for a species (schema id). */
    private speciesVar(id: number): string {
        return `species_${id}`;
    }

    /** Variable name for a source (schema id). */
    private sourceVar(id: number): string {
        return `source_${id}`;
    }

    /** Variable name for a boundary condition (schema id). */
    private boundaryVar(id: number): string {
        return `bc_${id}`;
    }

    /** Variable name for an export (schema id). */
    private exportVar(id: number): string {
        return `export_${id}`;
    }

    /** Variable name for the mesh (schema id). */
    private meshVar(id: number): string {
        return `mesh_${id}`;
    }

    /** Variable name for an implicit species (schema id). */
    private implicitVar(id: number): string {
        return `implicit_${id}`;
    }

    /** Variable name for a trap (schema id). */
    private trapVar(id: number): string {
        return `trap_${id}`;
    }

    /** Variable name for a reaction (schema id). */
    private reactionVar(id: number): string {
        return `reaction_${id}`;
    }

    /** Variable name for an initial condition (schema id). */
    private initialConditionVar(id: number): string {
        return `ic_${id}`;
    }

    /** Variable name for a gas species (schema id). */
    private gasSpeciesVar(id: number): string {
        return `gas_species_${id}`;
    }

    /** Variable name for an enclosure (schema id). */
    private enclosureVar(id: number): string {
        return `enclosure_${id}`;
    }

    /** Variable name for an interface (schema id). */
    private interfaceVar(id: number): string {
        return `interface_${id}`;
    }

    /** Gas-species variable by id (top-level collection wins, then inline enclosure species). */
    private resolveGasSpeciesVar(state: FestimState, speciesId: number | undefined, name: string | undefined): string {
        if (speciesId !== undefined && Number.isInteger(speciesId)) {
            return this.gasSpeciesVar(speciesId);
        }
        if (name !== undefined && name.trim().length > 0) {
            const top = (state.gasSpecies ?? []).find((entry) => entry.name === name);
            if (top !== undefined) {
                return this.gasSpeciesVar(top.id);
            }
            for (const enclosure of state.enclosures ?? []) {
                const inline = (enclosure.species ?? []).find((entry) => entry.name === name);
                if (inline !== undefined) {
                    return this.gasSpeciesVar(inline.id);
                }
            }
            return `F.GasSpecies(name=${formatString(name)})`;
        }
        return 'None';
    }

    /** Format a pressure value that may be a live gas-species pressure. */
    private formatPressureValue(state: FestimState, value: unknown, fallback = '0.0  # missing pressure'): string {
        if (typeof value === 'object' && value !== null && (value as Record<string, unknown>)['kind'] === 'gasSpecies') {
            const record = value as Record<string, unknown>;
            const speciesId = typeof record['speciesId'] === 'number' ? (record['speciesId'] as number) : undefined;
            const name = typeof record['name'] === 'string' ? (record['name'] as string) : undefined;
            return this.resolveGasSpeciesVar(state, speciesId, name);
        }
        return formatValue(value, fallback);
    }

    /** Resolve a gas-species id, name, or reference descriptor to its generated variable. */
    private gasSpeciesReferenceVar(state: FestimState, reference: unknown): string | undefined {
        const entries = this.allGasSpecies(state);
        const byId = (id: number | undefined): string | undefined => {
            if (id === undefined || !Number.isInteger(id)) {
                return undefined;
            }
            const match = entries.find((entry) => entry.id === id);
            return match !== undefined ? this.gasSpeciesVar(match.id) : undefined;
        };
        const byName = (name: string | undefined): string | undefined => {
            const trimmed = typeof name === 'string' ? name.trim() : '';
            if (trimmed.length === 0) {
                return undefined;
            }
            const match = entries.find((entry) => entry.name === trimmed);
            return match !== undefined ? this.gasSpeciesVar(match.id) : undefined;
        };
        if (typeof reference === 'number') {
            return byId(reference);
        }
        if (typeof reference === 'string') {
            return byName(reference) ?? (/^\d+$/.test(reference.trim()) ? byId(Number(reference.trim())) : undefined);
        }
        if (typeof reference === 'object' && reference !== null && !Array.isArray(reference)) {
            const record = reference as Record<string, unknown>;
            const id = typeof record['speciesId'] === 'number' ? (record['speciesId'] as number) : undefined;
            const name = typeof record['name'] === 'string' ? (record['name'] as string) : undefined;
            return byId(id) ?? byName(name);
        }
        return undefined;
    }

    /** First gas species declared by an enclosure (inline species, then top-level ids). */
    private firstEnclosureGasSpeciesVar(state: FestimState): string | undefined {
        const entries = this.allGasSpecies(state);
        for (const enclosure of state.enclosures ?? []) {
            for (const species of enclosure.species ?? []) {
                const match = entries.find((entry) => entry.id === species.id);
                if (match !== undefined) {
                    return this.gasSpeciesVar(match.id);
                }
            }
            for (const speciesId of enclosure.speciesIds ?? []) {
                const match = entries.find((entry) => entry.id === speciesId);
                if (match !== undefined) {
                    return this.gasSpeciesVar(match.id);
                }
            }
        }
        return undefined;
    }

    /**
     * Resolve a GasPressure export field: the export `name` (the Exports tab
     * stores the gas-species name there) wins, then `field`/`speciesId`/
     * `gasSpecies`, then the first gas species of an enclosure.
     */
    private resolveGasPressureExportVar(state: FestimState, exp: FestimExport): string | undefined {
        const named = this.gasSpeciesReferenceVar(state, exp.name);
        if (named !== undefined) {
            return named;
        }
        for (const key of ['field', 'speciesId', 'species', 'gasSpecies', 'gas_species']) {
            const referenced = this.gasSpeciesReferenceVar(state, valueField(exp, key));
            if (referenced !== undefined) {
                return referenced;
            }
        }
        return this.firstEnclosureGasSpeciesVar(state);
    }

    /** Whether the hydrogen model takes T from the companion `heat_model.py`. */
    private isHeatHandoff(state: FestimState): boolean {
        return state.temperature[0]?.kind === 'heat-handoff';
    }

    /** Whether generated code needs `ufl` (implantation, spatial callables, conditional presets). */
    private needsUfl(state: FestimState): boolean {
        if (JSON.stringify(state).includes('ufl.')) {
            return true;
        }
        const temperature = state.temperature[0];
        if (
            temperature !== undefined &&
            (temperature.kind === 'xt' || temperature.kind === 'conditional' || temperature.kind === 'expression')
        ) {
            return true;
        }
        for (const source of state.sources ?? []) {
            if (source.implantation !== undefined) {
                return true;
            }
            if (isCallableLike(source.value) && (descriptorArgs(source.value) ?? []).includes('x')) {
                return true;
            }
        }
        for (const bc of state.boundaryConditions ?? []) {
            if (isCallableLike(bc.value) && (descriptorArgs(bc.value) ?? []).includes('x')) {
                return true;
            }
            if (isCallableLike(bc.pressure) && (descriptorArgs(bc.pressure) ?? []).includes('x')) {
                return true;
            }
        }
        for (const exp of state.exports ?? []) {
            if (normalizeExportKind(exp.kind) === 'customfieldexport' && exp.expression !== undefined) {
                return true;
            }
        }
        return false;
    }

    /** Whether generated code needs `numpy` (locator predicates over `x`). */
    private needsNumpy(state: FestimState): boolean {
        const meshKind = state.mesh[0]?.kind;
        const oneDimensional = meshKind === undefined || meshKind === 'mesh1d';
        for (const subdomain of state.subdomains ?? []) {
            const locator = subdomain.locator;
            if (locator !== undefined && (locator.kind === 'isclose' || locator.kind === 'x-eq' || locator.kind === 'x-between')) {
                return true;
            }
            if (oneDimensional && subdomain.dim !== undefined) {
                return true;
            }
        }
        return false;
    }

    /** Whether an advection term authors a static spatial velocity expression. */
    private usesSpatialVelocity(state: FestimState): boolean {
        return this.allDriftTerms(state).some((term) => {
            if (term.kind !== 'advection') {
                return false;
            }
            const velocity = valueField(term, 'velocity') as Record<string, unknown> | undefined;
            return velocity !== undefined && velocity['kind'] === 'expression';
        });
    }

    /** All drift terms (canonical `driftTerms` plus deprecated `advectionTerms` entries). */
    private allDriftTerms(state: FestimState): FestimDriftTerm[] {
        const canonical = state.driftTerms ?? [];
        const legacyRaw = (state as unknown as Record<string, unknown>)['advectionTerms'];
        const legacy = Array.isArray(legacyRaw) ? (legacyRaw as FestimDriftTerm[]) : [];
        return [...canonical, ...legacy];
    }

    /** Variable name for a drift term (schema id). */
    private driftVar(id: number): string {
        return `drift_${id}`;
    }

    /** Format a locator predicate as a `lambda x:` body. */
    private locatorCode(locator: FestimLocator): string {
        const axis = locator.axis ?? 0;
        const coordinate = `x[${axis}]`;
        if (locator.kind === 'x-le') {
            return `lambda x: ${coordinate} <= ${formatNumber(locator.value as number)}`;
        }
        if (locator.kind === 'x-ge') {
            return `lambda x: ${coordinate} >= ${formatNumber(locator.value as number)}`;
        }
        if (locator.kind === 'x-eq' || locator.kind === 'isclose') {
            return `lambda x: np.isclose(${coordinate}, ${formatNumber(locator.value as number)})`;
        }
        if (locator.kind === 'x-between') {
            return `lambda x: np.logical_and(${coordinate} >= ${formatNumber(locator.min as number)}, ${coordinate} <= ${formatNumber(
                locator.max as number
            )})`;
        }
        return `lambda x: (${(locator.expr ?? 'True').trim()})`;
    }

    /** Format a checkpoint import call (`F.read_function_from_file`). */
    private checkpointCode(checkpoint: FestimCheckpointImport): string {
        const args: string[] = [
            `filename=${formatString(checkpoint.filename)}`,
            `name=${formatString(checkpoint.name ?? 'f')}`,
            `timestamp=${typeof checkpoint.timestamp === 'number' && Number.isFinite(checkpoint.timestamp) ? formatNumber(checkpoint.timestamp) : '0'}`
        ];
        if (checkpoint.family !== undefined) {
            args.push(`family=${formatString(checkpoint.family)}`);
        }
        if (checkpoint.order !== undefined) {
            args.push(`order=${formatNumber(checkpoint.order)}`);
        }
        if (checkpoint.meshId !== undefined) {
            args.push(`mesh=${this.meshVar(checkpoint.meshId)}.mesh`);
        }
        const backend = checkpoint.backend ?? inferCheckpointBackend(checkpoint.filename);
        if (backend !== undefined) {
            args.push(`backend=${formatString(backend)}`);
        }
        return `F.read_function_from_file(${args.join(', ')})`;
    }

    /** Checkpoint-format backend argument for a field export (`undefined` for visualisation formats). */
    private checkpointBackendArg(exp: FestimExport): string | undefined {
        if ((exp.format ?? '').toLowerCase() !== 'checkpoint') {
            return undefined;
        }
        return `backend=${formatString(checkpointExportBackend(exp.filename))}`;
    }

    /** Sorted, unique export-times argument (`undefined` when every step is exported). */
    private exportTimesArg(times: readonly number[] | undefined): string | undefined {
        const values = normalizeFestimExportTimes(times);
        return values.length > 0 ? `times=[${values.map((time) => formatNumber(time)).join(', ')}]` : undefined;
    }

    /** Checkpoint import carried by a temperature entry. */
    private temperatureCheckpoint(temperature: FestimTemperatureDefinition): FestimCheckpointImport | undefined {
        if (temperature.kind !== 'checkpoint') {
            return undefined;
        }
        return {
            filename: temperature.file ?? '',
            name: temperature.checkpointName ?? 'f',
            timestamp: temperature.checkpointTimestamp ?? 0,
            backend: temperature.checkpointBackend,
            family: temperature.checkpointFamily,
            order: temperature.checkpointOrder,
            meshId: temperature.checkpointMeshId
        };
    }

    /** Volume ids a reaction/trap applies to (explicit volume wins, otherwise one per volume). */
    private resolveVolumeIds(state: FestimState, volumeId: number | undefined): number[] {
        if (volumeId !== undefined && Number.isInteger(volumeId)) {
            return [volumeId];
        }
        const volumes = state.subdomains.filter((entry) => entry.kind === 'volume').map((entry) => entry.id);
        return volumes.length > 0 ? volumes : [0];
    }

    /** Expanded reaction variables (one reaction per volume). */
    private expandedReactionVars(state: FestimState): string[] {
        const vars: string[] = [];
        for (const reaction of state.reactions ?? []) {
            const volumeIds = this.resolveVolumeIds(state, numericField(reaction, 'volumeId', 'volume_id', 'volume'));
            if (volumeIds.length <= 1 && volumeIds[0] !== 0) {
                vars.push(this.reactionVar(reaction.id));
            } else if (volumeIds.length === 1 && volumeIds[0] === 0) {
                vars.push(this.reactionVar(reaction.id));
            } else {
                for (const volumeId of volumeIds) {
                    vars.push(`${this.reactionVar(reaction.id)}_volume_${volumeId}`);
                }
            }
        }
        return vars;
    }

    /** Expanded trap variables (one trap per volume). */
    private expandedTrapVars(state: FestimState): string[] {
        const vars: string[] = [];
        for (const trap of state.traps ?? []) {
            const volumeIds = this.resolveVolumeIds(state, numericField(trap, 'volumeId', 'volume_id', 'volume'));
            if (volumeIds.length <= 1) {
                vars.push(this.trapVar(trap.id));
            } else {
                for (const volumeId of volumeIds) {
                    vars.push(`${this.trapVar(trap.id)}_volume_${volumeId}`);
                }
            }
        }
        return vars;
    }

    /** Species variable by species name (per-species dict keys resolve to Species objects when known). */
    private speciesVarByName(state: FestimState, name: string): string {
        const match = state.species.find((species) => species.name === name);
        if (match !== undefined) {
            return this.speciesVar(match.id);
        }
        const implicit = (state.implicitSpecies ?? []).find((species) => species.name === name);
        if (implicit !== undefined) {
            return this.implicitVar(implicit.id);
        }
        return formatString(name);
    }

    /**
     * Species reference used inside a reaction side. Implicit species (empty
     * trap sites) live in their own id namespace and react as reactants, so
     * they resolve before solved species; this mirrors the Python generator.
     */
    private reactionSpeciesVar(state: FestimState, id: number): string {
        const implicit = (state.implicitSpecies ?? []).find((entry) => entry.id === id);
        return implicit !== undefined ? this.implicitVar(implicit.id) : this.speciesVar(id);
    }

    /** Format a per-species map as a Python dict with Species-object keys when species are known. */
    private formatSpeciesDict(state: FestimState, value: number | Record<string, number> | undefined, fallback: string): string {
        if (typeof value === 'number' && Number.isFinite(value)) {
            return formatNumber(value);
        }
        if (isRecordValue(value)) {
            const entries = Object.entries(value as Record<string, number>);
            if (entries.length === 0) {
                return fallback;
            }
            const items = entries.map(([key, entry]) => `${this.speciesVarByName(state, key)}: ${formatNumber(entry)}`);
            return `{${items.join(', ')}}`;
        }
        return fallback;
    }

    /** Resolve the material variable a volume references (`materialId` wins, then name). */
    private resolveMaterialRef(state: FestimState, subdomain: { materialId?: number; material?: string }): string {
        if (subdomain.materialId !== undefined && Number.isInteger(subdomain.materialId)) {
            return this.materialVar(subdomain.materialId);
        }
        if (subdomain.material !== undefined) {
            const match = state.materials.find((material) => material.name === subdomain.material);
            if (match !== undefined) {
                return this.materialVar(match.id);
            }
        }
        return 'None';
    }

    /** Resolve the surface variable a boundary condition references (`surfaceId` wins). */
    private resolveSurfaceRef(bc: { surfaceId?: number; subdomainId?: number }): string {
        const surfaceId = bc.surfaceId ?? bc.subdomainId;
        if (surfaceId !== undefined && Number.isInteger(surfaceId)) {
            return this.surfaceVar(surfaceId);
        }
        return 'None';
    }

    /**
     * Generate the mesh section.
     * @param state - The current {@link FestimState}.
     * @param includeComments - Whether to emit section comments.
     * @returns An array of code lines.
     */
    private generateMeshCode(state: FestimState, includeComments: boolean): string[] {
        const lines: string[] = [];
        if (includeComments) {
            lines.push('# Mesh');
        }
        if (state.mesh.length === 0) {
            lines.push('# No mesh defined (empty project)');
            lines.push('');
            return lines;
        }
        const mesh = state.mesh[0];
        if (mesh.kind === 'xdmf') {
            const volumeFile = mesh.volumeFile ?? '';
            const facetFile = mesh.facetFile ?? '';
            lines.push(
                `${this.meshVar(mesh.id)} = F.MeshFromXDMF(volume_file=${formatString(volumeFile)}, facet_file=${formatString(facetFile)}, ` +
                    `mesh_name=${formatString(mesh.meshName ?? 'Grid')}, volume_meshtags_name=${formatString(mesh.volumeMeshtagsName ?? 'Grid')}, ` +
                    `surface_meshtags_name=${formatString(mesh.surfaceMeshtagsName ?? 'Grid')})`
            );
            if (mesh.coordinateSystem !== undefined) {
                if (includeComments) {
                    lines.push(`# coordinate_system=${mesh.coordinateSystem}`);
                }
                lines.push(`${this.meshVar(mesh.id)}.coordinate_system = ${formatString(mesh.coordinateSystem)}`);
            }
            lines.push('');
            return lines;
        }
        if (mesh.kind === 'dolfinx') {
            const dolfinxMesh = mesh.dolfinxMesh ?? '';
            if (dolfinxMesh.trim().length > 0) {
                const args: string[] = [`mesh=${dolfinxMesh.trim()}`];
                if (mesh.coordinateSystem !== undefined) {
                    args.push(`coordinate_system=${formatString(mesh.coordinateSystem)}`);
                }
                lines.push(`${this.meshVar(mesh.id)} = F.Mesh(${args.join(', ')})`);
            } else {
                if (includeComments) {
                    lines.push('# Build the DOLFINx mesh externally and assign it before initialise()');
                }
                lines.push(`${this.meshVar(mesh.id)} = None  # F.Mesh requires a dolfinx.mesh.Mesh object`);
            }
            lines.push('');
            return lines;
        }
        if (mesh.kind !== 'mesh1d') {
            lines.push(`# mesh_${mesh.id} (${mesh.kind}) not yet supported`);
            lines.push(`${this.meshVar(mesh.id)} = None`);
            lines.push('');
            return lines;
        }
        if (mesh.gradedRefinement !== undefined && includeComments) {
            lines.push(`# Graded refinement preset: ${mesh.gradedRefinement.type} (vertices already materialized)`);
        }
        let verticesLiteral: string | undefined;
        if (mesh.vertices !== undefined) {
            const vertices = mesh.vertices.filter((value) => typeof value === 'number' && Number.isFinite(value));
            verticesLiteral = `[${vertices.map((value) => formatNumber(value)).join(', ')}]`;
        } else if (mesh.blocks !== undefined) {
            const blocks = mesh.blocks.map((block) => `[${block.map((value) => formatNumber(value)).join(', ')}]`);
            verticesLiteral = `[${blocks.join(', ')}]`;
        }
        if (verticesLiteral === undefined) {
            lines.push(`# mesh_${mesh.id} has no vertices; 1D emission skipped`);
            lines.push(`${this.meshVar(mesh.id)} = None`);
            lines.push('');
            return lines;
        }
        const args: string[] = [`vertices=${verticesLiteral}`];
        if (mesh.coordinateSystem !== undefined) {
            args.push(`coordinate_system=${formatString(mesh.coordinateSystem)}`);
        }
        lines.push(`${this.meshVar(mesh.id)} = F.Mesh1D(${args.join(', ')})`);
        lines.push('');
        return lines;
    }

    /**
     * Generate the subdomains section.
     * @param state - The current {@link FestimState}.
     * @param includeComments - Whether to emit section comments.
     * @returns An array of code lines.
     */
    private generateSubdomainCode(state: FestimState, includeComments: boolean): string[] {
        const lines: string[] = [];
        if (includeComments) {
            lines.push('# Subdomains');
        }
        if (state.subdomains.length === 0) {
            lines.push('# No subdomains defined');
            lines.push('');
            return lines;
        }
        const meshKind = state.mesh[0]?.kind ?? 'mesh1d';
        for (const subdomain of state.subdomains) {
            const dimSet = Number.isInteger(subdomain.dim);
            if (meshKind === 'mesh1d') {
                if (subdomain.kind === 'volume') {
                    if (dimSet) {
                        const xPoint =
                            typeof subdomain.x === 'number' && Number.isFinite(subdomain.x) ? subdomain.x : (subdomain.borders?.[0] ?? 0);
                        lines.push(
                            `${this.volumeVar(subdomain.id)} = F.VolumeSubdomain(id=${subdomain.id}, material=None, dim=${subdomain.dim}, locator=lambda x: np.isclose(x[0], ${formatNumber(
                                xPoint
                            )}))`
                        );
                    } else if (Array.isArray(subdomain.borders) && subdomain.borders.length === 2) {
                        const [x0, x1] = subdomain.borders;
                        lines.push(
                            `${this.volumeVar(subdomain.id)} = F.VolumeSubdomain1D(id=${subdomain.id}, borders=(${formatNumber(x0)}, ${formatNumber(
                                x1
                            )}), material=None)`
                        );
                    } else {
                        lines.push(`# volume_${subdomain.id} missing borders; 1D emission skipped`);
                        lines.push(`${this.volumeVar(subdomain.id)} = None`);
                    }
                } else {
                    if (dimSet) {
                        const xPoint = typeof subdomain.x === 'number' && Number.isFinite(subdomain.x) ? subdomain.x : 0;
                        lines.push(
                            `${this.surfaceVar(subdomain.id)} = F.SurfaceSubdomain(id=${subdomain.id}, dim=${subdomain.dim}, locator=lambda x: np.isclose(x[0], ${formatNumber(
                                xPoint
                            )}))`
                        );
                    } else if (typeof subdomain.x === 'number' && Number.isFinite(subdomain.x)) {
                        lines.push(
                            `${this.surfaceVar(subdomain.id)} = F.SurfaceSubdomain1D(id=${subdomain.id}, x=${formatNumber(subdomain.x)})`
                        );
                    } else {
                        lines.push(`# surface_${subdomain.id} missing x; 1D emission skipped`);
                        lines.push(`${this.surfaceVar(subdomain.id)} = None`);
                    }
                }
                continue;
            }
            if (subdomain.kind === 'volume') {
                const args: string[] = [`id=${subdomain.id}`, 'material=None'];
                if (dimSet) {
                    args.push(`dim=${subdomain.dim}`);
                }
                if (meshKind === 'dolfinx' && subdomain.locator !== undefined) {
                    args.push(`locator=${this.locatorCode(subdomain.locator)}`);
                }
                if (subdomain.name !== undefined) {
                    args.push(`name=${formatString(subdomain.name)}`);
                }
                lines.push(`${this.volumeVar(subdomain.id)} = F.VolumeSubdomain(${args.join(', ')})`);
            } else {
                const args: string[] = [`id=${subdomain.id}`];
                if (dimSet) {
                    args.push(`dim=${subdomain.dim}`);
                }
                if (meshKind === 'dolfinx' && subdomain.locator !== undefined) {
                    args.push(`locator=${this.locatorCode(subdomain.locator)}`);
                }
                lines.push(`${this.surfaceVar(subdomain.id)} = F.SurfaceSubdomain(${args.join(', ')})`);
            }
        }
        lines.push('');
        return lines;
    }

    /**
     * Bind materials to volume subdomains after the material section.
     *
     * Volumes are constructed with `material=None` because the fixed section
     * order emits subdomains before materials; assigning afterwards keeps the
     * script runnable without reordering the authored sections.
     * @param state - The current {@link FestimState}.
     * @param includeComments - Whether to emit section comments.
     * @returns An array of code lines.
     */
    private generateMaterialBindingCode(state: FestimState, includeComments: boolean): string[] {
        const volumes = state.subdomains.filter((subdomain) => subdomain.kind === 'volume');
        if (volumes.length === 0) {
            return [];
        }
        const lines: string[] = [];
        if (includeComments) {
            lines.push('# Bind materials to volumes');
        }
        for (const subdomain of volumes) {
            const materialRef = this.resolveMaterialRef(state, subdomain);
            lines.push(`${this.volumeVar(subdomain.id)}.material = ${materialRef}`);
        }
        lines.push('');
        return lines;
    }

    /**
     * Generate the materials section.
     * @param state - The current {@link FestimState}.
     * @param includeComments - Whether to emit section comments.
     * @returns An array of code lines.
     */
    private generateMaterialCode(state: FestimState, includeComments: boolean): string[] {
        const lines: string[] = [];
        if (includeComments) {
            lines.push('# Materials');
        }
        if (state.materials.length === 0) {
            lines.push('# No materials defined');
            lines.push('');
            return lines;
        }
        let cfdOverrideIndex = 0;
        for (const material of state.materials) {
            const args: string[] = [];
            const cfdDiffusivity =
                material.diffusivity !== undefined
                    ? this.cfdDiffusivityCode(material.diffusivity, state, includeComments, cfdOverrideIndex++)
                    : undefined;
            if (cfdDiffusivity !== undefined) {
                lines.push(...cfdDiffusivity.lines);
                args.push(`D=${cfdDiffusivity.variable}`);
            } else {
                // FESTIM requires both diffusion arguments even for a heat-only
                // material; the neutral zero placeholder keeps the constructor
                // valid (validation still requires real values for hydrogen cases).
                args.push(`D_0=${this.formatSpeciesDict(state, material.d0, '0.0')}`);
                args.push(`E_D=${this.formatSpeciesDict(state, material.eD, '0.0')}`);
            }
            if (material.kS0 !== undefined) {
                args.push(`K_S_0=${this.formatSpeciesDict(state, material.kS0, '0.0')}`);
            }
            if (material.eKS !== undefined) {
                args.push(`E_K_S=${this.formatSpeciesDict(state, material.eKS, '0.0')}`);
            }
            if (material.solubilityLaw !== undefined) {
                const law = material.solubilityLaw === 'sievert' ? 'SIEVERT' : material.solubilityLaw === 'henry' ? 'HENRY' : 'NONE';
                args.push(`solubility_law=F.SolubilityLaw.${law}`);
            }
            if (material.thermalConductivity !== undefined) {
                args.push(`thermal_conductivity=${formatThermalValue(material.thermalConductivity)}`);
            }
            if (material.density !== undefined) {
                args.push(`density=${formatThermalValue(material.density)}`);
            }
            if (material.heatCapacity !== undefined) {
                args.push(`heat_capacity=${formatThermalValue(material.heatCapacity)}`);
            }
            args.push(`name=${formatString(material.name)}`);
            lines.push(`${this.materialVar(material.id)} = F.Material(${args.join(', ')})`);
        }
        lines.push('');
        return lines;
    }

    /**
     * Emit the `D_eff` checkpoint read for a CFD-derived material diffusivity.
     * The variable name is fixed (`cfd_D_eff`, then a numeric suffix for an
     * invalid multi-override case) so generated scripts stay recognizable; it
     * cannot collide with the `mat_`/`species_`/`vol_`/`surf_` families.
     */
    private cfdDiffusivityCode(
        override: FestimDiffusivityOverride,
        state: FestimState,
        includeComments: boolean,
        index: number
    ): { lines: string[]; variable: string } {
        const variable = index === 0 ? 'cfd_D_eff' : `cfd_D_eff_${index + 1}`;
        const checkpoint: FestimCheckpointImport = {
            ...override.checkpoint,
            name: override.checkpoint.name ?? 'D_eff',
            timestamp: override.checkpoint.timestamp ?? 0,
            backend: override.checkpoint.backend ?? 'h5py',
            meshId: override.checkpoint.meshId ?? state.mesh[0]?.id
        };
        const lines: string[] = [];
        if (includeComments) {
            lines.push('# CFD-derived diffusivity (same-mesh checkpoint D_eff)');
        }
        lines.push(`${variable} = ${this.checkpointCode(checkpoint)}`);
        return { lines, variable };
    }

    /**
     * Generate the species section.
     * @param state - The current {@link FestimState}.
     * @param includeComments - Whether to emit section comments.
     * @returns An array of code lines.
     */
    private generateSpeciesCode(state: FestimState, includeComments: boolean): string[] {
        const lines: string[] = [];
        if (includeComments) {
            lines.push('# Species');
        }
        if (state.species.length === 0) {
            lines.push('# No species defined');
            lines.push('');
            return lines;
        }
        for (const species of state.species) {
            const args: string[] = [`name=${formatString(species.name)}`, `mobile=${species.mobile ? 'True' : 'False'}`];
            if (Array.isArray(species.subdomains) && species.subdomains.length > 0) {
                const refs = species.subdomains.map((id) => this.volumeVar(id)).join(', ');
                args.push(`subdomains=[${refs}]`);
            }
            lines.push(`${this.speciesVar(species.id)} = F.Species(${args.join(', ')})`);
        }
        lines.push('');
        return lines;
    }

    /**
     * Generate the implicit-species section.
     * @param state - The current {@link FestimState}.
     * @param includeComments - Whether to emit section comments.
     * @returns An array of code lines.
     */
    private generateImplicitSpeciesCode(state: FestimState, includeComments: boolean): string[] {
        const lines: string[] = [];
        const entries = state.implicitSpecies ?? [];
        if (includeComments) {
            lines.push('# Implicit species');
        }
        if (entries.length === 0) {
            if (includeComments) {
                lines.push('# No implicit species defined');
            }
            lines.push('');
            return lines;
        }
        for (const entry of entries) {
            const args: string[] = [`n=${formatValue(valueField(entry, 'n'), '0.0  # missing n')}`];
            if (Array.isArray(entry.others) && entry.others.length > 0) {
                const refs = entry.others.map((id) => this.speciesVar(id)).join(', ');
                args.push(`others=[${refs}]`);
            }
            if (entry.name !== undefined) {
                args.push(`name=${formatString(entry.name)}`);
            }
            lines.push(`${this.implicitVar(entry.id)} = F.ImplicitSpecies(${args.join(', ')})`);
        }
        lines.push('');
        return lines;
    }

    /**
     * Generate the traps section (one trap per volume for multi-material).
     * @param state - The current {@link FestimState}.
     * @param includeComments - Whether to emit section comments.
     * @returns An array of code lines.
     */
    private generateTrapCode(state: FestimState, includeComments: boolean): string[] {
        const lines: string[] = [];
        const entries = state.traps ?? [];
        if (includeComments) {
            lines.push('# Traps');
        }
        if (entries.length === 0) {
            if (includeComments) {
                lines.push('# No traps defined');
            }
            lines.push('');
            return lines;
        }
        for (const trap of entries) {
            const volumeIds = this.resolveVolumeIds(state, numericField(trap, 'volumeId', 'volume_id', 'volume'));
            const mobileSpeciesId = numericField(trap, 'mobileSpeciesId', 'mobile_species_id', 'speciesId', 'species_id');
            const mobileSpecies = mobileSpeciesId !== undefined ? this.speciesVar(mobileSpeciesId) : 'None';
            const k0 = numericField(trap, 'k0', 'k_0');
            const eK = numericField(trap, 'eK', 'e_k', 'Ek', 'E_k');
            const p0 = numericField(trap, 'p0', 'p_0');
            const eP = numericField(trap, 'eP', 'e_p', 'Ep', 'E_p');
            const n = numericField(trap, 'n');
            for (const volumeId of volumeIds) {
                const varName = volumeIds.length <= 1 ? this.trapVar(trap.id) : `${this.trapVar(trap.id)}_volume_${volumeId}`;
                const volumeRef = volumeId === 0 ? 'None' : this.volumeVar(volumeId);
                const args: string[] = [];
                args.push(`name=${formatString(trap.name ?? `Trap-${trap.id}`)}`);
                args.push(`mobile_species=${mobileSpecies}`);
                args.push(`k_0=${k0 !== undefined ? formatNumber(k0) : '0.0  # missing k_0'}`);
                args.push(`E_k=${eK !== undefined ? formatNumber(eK) : '0.0  # missing E_k'}`);
                if (p0 !== undefined) {
                    args.push(`p_0=${formatNumber(p0)}`);
                }
                if (eP !== undefined) {
                    args.push(`E_p=${formatNumber(eP)}`);
                }
                args.push(`n=${n !== undefined ? formatNumber(n) : '0.0  # missing n'}`);
                args.push(`volume=${volumeRef}`);
                const nameComment = trap.name !== undefined ? `  # ${trap.name}` : '';
                lines.push(`${varName} = F.Trap(${args.join(', ')})${nameComment}`);
            }
        }
        lines.push('');
        return lines;
    }

    /**
     * Generate the reactions section (one reaction per volume; the schema
     * names the reaction and the generated Python names the reaction).
     * @param state - The current {@link FestimState}.
     * @param includeComments - Whether to emit section comments.
     * @returns An array of code lines.
     */
    private generateReactionCode(state: FestimState, includeComments: boolean): string[] {
        const lines: string[] = [];
        if (includeComments) {
            lines.push('# Reactions');
        }
        if (state.reactions.length === 0) {
            if (includeComments) {
                lines.push('# No reactions defined');
            }
            lines.push('');
            return lines;
        }
        for (const reaction of state.reactions) {
            const { reactants, products } = reactionSides(reaction);
            const volumeIds = this.resolveVolumeIds(state, numericField(reaction, 'volumeId', 'volume_id', 'volume'));
            for (const volumeId of volumeIds) {
                const varName =
                    volumeIds.length <= 1 ? this.reactionVar(reaction.id) : `${this.reactionVar(reaction.id)}_volume_${volumeId}`;
                const volumeRef = volumeId === 0 ? 'None' : this.volumeVar(volumeId);
                const reactantRefs = reactants.map((id) => this.reactionSpeciesVar(state, id));
                const productRefs = products.map((id) => this.reactionSpeciesVar(state, id));
                const reactantRef = reactantRefs[0] ?? 'None';
                const productRef = productRefs[0] ?? 'None';
                // FESTIM accepts a list for multi-reactant/-product kinetics;
                // duplicates still encode stoichiometry.
                const reactantArg = reactantRefs.length > 1 ? `[${reactantRefs.join(', ')}]` : reactantRef;
                const productArg = productRefs.length > 1 ? `[${productRefs.join(', ')}]` : productRef;
                const nameComment = reaction.name !== undefined ? `  # ${reaction.name}` : '';
                const argToSpeciesRaw = valueField(reaction, 'argToSpecies', 'arg_to_species') as Record<string, number> | undefined;
                let argToSpeciesArg = '';
                if (argToSpeciesRaw !== undefined && isRecordValue(argToSpeciesRaw)) {
                    const items = Object.entries(argToSpeciesRaw).map(
                        ([key, speciesId]) => `${formatString(key)}: ${this.speciesVar(speciesId)}`
                    );
                    argToSpeciesArg = `, arg_to_species={${items.join(', ')}}`;
                }
                if (reaction.kind === 'arrhenius') {
                    const k0 = numericField(reaction, 'k0', 'k_0');
                    const eK = numericField(reaction, 'eK', 'e_k', 'Ek', 'E_k');
                    const p0 = numericField(reaction, 'p0', 'p_0');
                    const eP = numericField(reaction, 'eP', 'e_p', 'Ep', 'E_p');
                    const args: string[] = [
                        `reactant=${reactantArg}`,
                        `k_0=${k0 !== undefined ? formatNumber(k0) : '0.0  # missing k_0'}`,
                        `E_k=${eK !== undefined ? formatNumber(eK) : '0.0  # missing E_k'}`,
                        `volume=${volumeRef}`
                    ];
                    if (productRefs.length > 0) {
                        args.push(`product=${productArg}`);
                    }
                    if (p0 !== undefined) {
                        args.push(`p_0=${formatNumber(p0)}`);
                    }
                    if (eP !== undefined) {
                        args.push(`E_p=${formatNumber(eP)}`);
                    }
                    lines.push(`${varName} = F.ArrheniusReaction(${args.join(', ')})${nameComment}`);
                } else if (reaction.kind === 'generic') {
                    const forwardRate = formatValue(
                        valueField(reaction, 'forwardRate', 'forward_rate', 'forward'),
                        '0.0  # missing forward_rate'
                    );
                    const args: string[] = [
                        `volume=${volumeRef}`,
                        `reactant=${reactantArg}`,
                        `product=${productArg}`,
                        `forward_rate=${forwardRate}`
                    ];
                    const backwardRate = valueField(reaction, 'backwardRate', 'backward_rate', 'backward');
                    if (backwardRate !== undefined) {
                        args.push(`backward_rate=${formatValue(backwardRate)}`);
                    }
                    lines.push(`${varName} = F.GenericReaction(${args.join(', ')}${argToSpeciesArg})${nameComment}`);
                } else if (reaction.kind === 'base') {
                    const reactionRate = formatValue(
                        valueField(reaction, 'reactionRate', 'reaction_rate', 'rate'),
                        '0.0  # missing reaction_rate'
                    );
                    const args: string[] = [`reaction_rate=${reactionRate}`, `volume=${volumeRef}`, `reactant=${reactantArg}`];
                    if (productRefs.length > 0) {
                        args.push(`product=${productArg}`);
                    }
                    lines.push(`${varName} = F.ReactionBase(${args.join(', ')}${argToSpeciesArg})${nameComment}`);
                } else if (reaction.kind === 'decay') {
                    const halfLife = numericField(reaction, 'halfLife', 'half_life', 'half_life_s');
                    const args: string[] = [
                        `reactant=${reactantArg}`,
                        `half_life=${halfLife !== undefined ? formatNumber(halfLife) : '0.0  # missing half_life'}`,
                        `volume=${volumeRef}`
                    ];
                    if (productRefs.length > 0) {
                        args.push(`product=${productArg}`);
                    }
                    lines.push(`${varName} = F.DecayReaction(${args.join(', ')})${nameComment}`);
                } else {
                    lines.push(`# ${varName} (${reaction.kind}) not supported`);
                    lines.push(`${varName} = None`);
                }
            }
        }
        lines.push('');
        return lines;
    }

    /**
     * Generate the sources section.
     * @param state - The current {@link FestimState}.
     * @param includeComments - Whether to emit section comments.
     * @returns An array of code lines.
     */
    private generateSourceCode(state: FestimState, includeComments: boolean): string[] {
        const lines: string[] = [];
        if (includeComments) {
            lines.push('# Sources');
        }
        if (state.sources.length === 0) {
            lines.push('# No sources defined');
            lines.push('');
            return lines;
        }
        for (const source of state.sources) {
            const volume = source.volumeId !== undefined && Number.isInteger(source.volumeId) ? this.volumeVar(source.volumeId) : 'None';
            const checkpoint = valueField(source, 'checkpoint') as FestimCheckpointImport | undefined;
            const checkpointValue =
                checkpoint !== undefined && typeof checkpoint.filename === 'string' && checkpoint.filename.trim().length > 0
                    ? this.checkpointCode(checkpoint)
                    : undefined;
            if (source.kind === 'heat') {
                const value = checkpointValue ?? formatValue(valueField(source, 'value'), '0.0  # missing heat source value');
                lines.push(`${this.sourceVar(source.id)} = F.HeatSource(value=${value}, volume=${volume})`);
                continue;
            }
            const implantation = source.implantation;
            let value: string;
            if (checkpointValue !== undefined) {
                value = checkpointValue;
            } else if (
                implantation !== undefined &&
                isFiniteNumberLocal(implantation.phi) &&
                isFiniteNumberLocal(implantation.rP) &&
                isFiniteNumberLocal(implantation.sigma)
            ) {
                value = `lambda x: (${formatNumber(implantation.phi)} / (${formatNumber(
                    implantation.sigma
                )} * ufl.sqrt(2 * ufl.pi)) * ufl.exp(-(((x[0] - ${formatNumber(implantation.rP)}) / ${formatNumber(implantation.sigma)}) ** 2) / 2))  # implantation Gaussian (ufl)`;
            } else {
                value = formatValue(valueField(source, 'value'), '0.0  # missing source value');
            }
            const species =
                source.speciesId !== undefined && Number.isInteger(source.speciesId) ? this.speciesVar(source.speciesId) : 'None';
            const args: string[] = [`value=${value}`, `volume=${volume}`, `species=${species}`];
            const dependent = valueField(source, 'speciesDependentValue', 'species_dependent_value') as
                Record<string, number | FestimCallableValue> | undefined;
            if (checkpointValue === undefined && dependent !== undefined && isRecordValue(dependent)) {
                const items = Object.entries(dependent).map(([key, entry]) => `${formatString(key)}: ${formatValue(entry)}`);
                args.push(`species_dependent_value={${items.join(', ')}}`);
            }
            lines.push(`${this.sourceVar(source.id)} = F.ParticleSource(${args.join(', ')})`);
        }
        lines.push('');
        return lines;
    }

    /**
     * Generate the boundary-conditions section.
     * @param state - The current {@link FestimState}.
     * @param includeComments - Whether to emit section comments.
     * @returns An array of code lines.
     */
    private generateBoundaryConditionCode(state: FestimState, includeComments: boolean): string[] {
        const lines: string[] = [];
        if (includeComments) {
            lines.push('# Boundary conditions');
        }
        if (state.boundaryConditions.length === 0) {
            lines.push('# No boundary conditions defined');
            lines.push('');
            return lines;
        }
        for (const bc of state.boundaryConditions) {
            const subdomain = this.resolveSurfaceRef(bc);
            const species = bc.speciesId !== undefined && Number.isInteger(bc.speciesId) ? this.speciesVar(bc.speciesId) : 'None';
            const weakArgs = (args: string[]): string[] => {
                if (bc.enforceWeakly === true) {
                    args.push('enforce_weakly=True');
                }
                if (bc.penalty !== undefined && typeof bc.penalty === 'number' && Number.isFinite(bc.penalty)) {
                    args.push(`penalty=${formatNumber(bc.penalty)}`);
                }
                return args;
            };
            if (bc.kind === 'fixed-concentration') {
                const args = weakArgs([`subdomain=${subdomain}`, `value=${formatBCValue(bc.value)}`, `species=${species}`]);
                lines.push(`${this.boundaryVar(bc.id)} = F.FixedConcentrationBC(${args.join(', ')})`);
            } else if (bc.kind === 'fixed-temperature') {
                const args = weakArgs([`subdomain=${subdomain}`, `value=${formatBCValue(bc.value)}`]);
                lines.push(`${this.boundaryVar(bc.id)} = F.FixedTemperatureBC(${args.join(', ')})`);
            } else if (bc.kind === 'particle-flux') {
                lines.push(
                    `${this.boundaryVar(bc.id)} = F.ParticleFluxBC(subdomain=${subdomain}, value=${formatBCValue(bc.value)}, species=${species})`
                );
            } else if (bc.kind === 'heat-flux') {
                lines.push(`${this.boundaryVar(bc.id)} = F.HeatFluxBC(subdomain=${subdomain}, value=${formatBCValue(bc.value)})`);
            } else if (bc.kind === 'henry') {
                const h0 = numericField(bc, 'h0', 'h_0', 'H_0');
                const eH = numericField(bc, 'eH', 'e_h', 'E_H');
                const args = weakArgs([
                    `subdomain=${subdomain}`,
                    `H_0=${h0 !== undefined ? formatNumber(h0) : '0.0  # missing H_0'}`,
                    `E_H=${eH !== undefined ? formatNumber(eH) : '0.0  # missing E_H'}`,
                    `pressure=${this.formatPressureValue(state, valueField(bc, 'pressure'), '0.0  # missing pressure')}`,
                    `species=${species}`
                ]);
                lines.push(`${this.boundaryVar(bc.id)} = F.HenrysBC(${args.join(', ')})`);
            } else if (bc.kind === 'sievert') {
                const s0 = numericField(bc, 's0', 's_0', 'S_0');
                const eS = numericField(bc, 'eS', 'e_s', 'E_S');
                const args = weakArgs([
                    `subdomain=${subdomain}`,
                    `S_0=${s0 !== undefined ? formatNumber(s0) : '0.0  # missing S_0'}`,
                    `E_S=${eS !== undefined ? formatNumber(eS) : '0.0  # missing E_S'}`,
                    `pressure=${this.formatPressureValue(state, valueField(bc, 'pressure'), '0.0  # missing pressure')}`,
                    `species=${species}`
                ]);
                lines.push(`${this.boundaryVar(bc.id)} = F.SievertsBC(${args.join(', ')})`);
            } else if (bc.kind === 'surface-reaction') {
                const reactantIds = bc.reactantIds ?? bc.speciesIds ?? (bc.speciesId !== undefined ? [bc.speciesId] : []);
                const reactantList = reactantIds.map((id) => this.speciesVar(id)).join(', ');
                const kR0 = numericField(bc, 'kR0', 'k_r0', 'kr0');
                const eKr = numericField(bc, 'eKr', 'eKR', 'e_kr', 'ekr', 'E_kr');
                const kD0 = numericField(bc, 'kD0', 'k_d0', 'kd0');
                const eKd = numericField(bc, 'eKd', 'eKD', 'e_kd', 'ekd', 'E_kd');
                const args: string[] = [
                    `reactant=[${reactantList}]`,
                    `gas_pressure=${this.formatPressureValue(state, valueField(bc, 'gasPressure', 'gas_pressure'), '0.0  # missing gas_pressure')}`,
                    `k_r0=${kR0 !== undefined ? formatNumber(kR0) : '0.0  # missing k_r0'}`,
                    `E_kr=${eKr !== undefined ? formatNumber(eKr) : '0.0  # missing E_kr'}`,
                    `k_d0=${kD0 !== undefined ? formatNumber(kD0) : '0.0  # missing k_d0'}`,
                    `E_kd=${eKd !== undefined ? formatNumber(eKd) : '0.0  # missing E_kd'}`,
                    `subdomain=${subdomain}`
                ];
                lines.push(`${this.boundaryVar(bc.id)} = F.SurfaceReactionBC(${args.join(', ')})`);
            } else if (bc.kind === 'outflow') {
                lines.push(`${this.boundaryVar(bc.id)} = F.OutflowBC(subdomain=${subdomain}, species=${species})`);
            } else {
                lines.push(`# bc_${bc.id} (${bc.kind}) not supported`);
                lines.push(`${this.boundaryVar(bc.id)} = None`);
            }
        }
        lines.push('');
        return lines;
    }

    /**
     * Generate the initial-conditions section.
     * @param state - The current {@link FestimState}.
     * @param includeComments - Whether to emit section comments.
     * @returns An array of code lines.
     */
    private generateInitialConditionCode(state: FestimState, includeComments: boolean): string[] {
        const lines: string[] = [];
        if (includeComments) {
            lines.push('# Initial conditions');
        }
        if (state.initialConditions.length === 0) {
            if (includeComments) {
                lines.push('# No initial conditions defined');
            }
            lines.push('');
            return lines;
        }
        for (const entry of state.initialConditions) {
            const volume = entry.volumeId !== undefined && Number.isInteger(entry.volumeId) ? this.volumeVar(entry.volumeId) : 'None';
            const checkpoint = valueField(entry, 'checkpoint') as FestimCheckpointImport | undefined;
            const value =
                checkpoint !== undefined && typeof checkpoint.filename === 'string' && checkpoint.filename.trim().length > 0
                    ? this.checkpointCode(checkpoint)
                    : formatValue(valueField(entry, 'value'), '0.0  # missing initial value');
            if (entry.kind === 'temperature') {
                lines.push(`${this.initialConditionVar(entry.id)} = F.InitialTemperature(value=${value}, volume=${volume})`);
            } else {
                const species =
                    entry.speciesId !== undefined && Number.isInteger(entry.speciesId) ? this.speciesVar(entry.speciesId) : 'None';
                const args: string[] = [`value=${value}`, `volume=${volume}`, `species=${species}`];
                const dependent = valueField(entry, 'speciesDependentValue', 'species_dependent_value') as
                    Record<string, unknown> | undefined;
                if (dependent !== undefined && isRecordValue(dependent)) {
                    const items = Object.entries(dependent).map(
                        ([key, dependentValue]) => `${formatString(key)}: ${formatValue(dependentValue)}`
                    );
                    args.push(`species_dependent_value={${items.join(', ')}}`);
                }
                lines.push(`${this.initialConditionVar(entry.id)} = F.InitialConcentration(${args.join(', ')})`);
            }
        }
        lines.push('');
        return lines;
    }

    /**
     * Generate the drift-terms section (Soret, electromigration, stress, and
     * advection in divergence form, with the canonical `drift_terms` problem
     * argument).
     * @param state - The current {@link FestimState}.
     * @param includeComments - Whether to emit section comments.
     * @returns An array of code lines.
     */
    /**
     * Helper that reads a vector velocity checkpoint into a `fem.Function` on
     * the model mesh. FESTIM's `read_function_from_file` builds a scalar space,
     * so vector velocities use `io4dolfinx.read_function` directly.
     */
    private velocityCheckpointHelperLines(): string[] {
        return [
            'def _festim_velocity_from_checkpoint(mesh, filename, name, timestamp, family, order, backend):',
            '    import io4dolfinx',
            '    import basix.ufl',
            '    import dolfinx.fem',
            '    element = basix.ufl.element(family, mesh.topology.cell_name(), order, shape=(mesh.geometry.dim,))',
            '    space = dolfinx.fem.functionspace(mesh, element)',
            '    velocity = dolfinx.fem.Function(space)',
            '    io4dolfinx.read_function(filename, velocity, time=timestamp, name=name, backend=backend)',
            '    return velocity',
            ''
        ];
    }

    /** Read one uploaded velocity checkpoint on the model mesh. */
    private velocityCheckpointCode(checkpoint: FestimCheckpointImport, meshId: number | undefined): string {
        const meshRef = meshId !== undefined ? `${this.meshVar(meshId)}.mesh` : 'mesh.mesh';
        const backend = checkpoint.backend ?? inferCheckpointBackend(checkpoint.filename) ?? 'h5py';
        const timestamp = typeof checkpoint.timestamp === 'number' && Number.isFinite(checkpoint.timestamp) ? checkpoint.timestamp : 0;
        return `_festim_velocity_from_checkpoint(${meshRef}, ${formatString(checkpoint.filename)}, ${formatString(
            checkpoint.name ?? 'velocity'
        )}, ${formatNumber(timestamp)}, ${formatString(checkpoint.family ?? 'P')}, ${checkpoint.order ?? 1}, ${formatString(backend)})`;
    }

    private generateDriftCode(state: FestimState, includeComments: boolean): string[] {
        const lines: string[] = [];
        const terms = this.allDriftTerms(state);
        if (includeComments) {
            lines.push('# Drift terms');
            lines.push('# Divergence form: J = -D grad(c) + c v; flux BCs constrain the total flux');
        }
        if (terms.length === 0) {
            if (includeComments) {
                lines.push('# No drift terms defined');
            }
            lines.push('');
            return lines;
        }
        const meshId = state.mesh[0]?.id;
        const meshRef = meshId !== undefined ? `${this.meshVar(meshId)}.mesh` : 'None';
        const usesConstantVelocity = terms.some((term) => {
            if (term.kind !== 'advection') {
                return false;
            }
            const record = valueField(term, 'velocity') as Record<string, unknown> | undefined;
            if (record === undefined) {
                return false;
            }
            if (record['kind'] === 'callable-t') {
                return parseConstantVectorLiteral(record['expr']) !== undefined;
            }
            return isCallableLike(record) && parseConstantVectorLiteral((record as { expr?: unknown }).expr) !== undefined;
        });
        if (usesConstantVelocity) {
            lines.push(...constantVelocityHelperLines());
            lines.push('');
        }
        const usesVelocityCheckpoint = terms.some((term) => {
            if (term.kind !== 'advection') {
                return false;
            }
            const record = valueField(term, 'velocity') as Record<string, unknown> | undefined;
            if (record?.['kind'] !== 'fem-function') {
                return false;
            }
            const checkpoint = record['checkpoint'] as FestimCheckpointImport | undefined;
            return (
                (typeof checkpoint?.filename === 'string' && checkpoint.filename.trim().length > 0) ||
                (typeof record['filename'] === 'string' && (record['filename'] as string).trim().length > 0)
            );
        });
        if (usesVelocityCheckpoint) {
            lines.push(...this.velocityCheckpointHelperLines());
        }
        for (const term of terms) {
            const species = term.speciesId !== undefined && Number.isInteger(term.speciesId) ? this.speciesVar(term.speciesId) : 'None';
            const subdomain =
                term.subdomainId !== undefined && Number.isInteger(term.subdomainId) ? this.volumeVar(term.subdomainId) : 'None';
            const nameComment = term.name !== undefined ? `  # ${term.name}` : '';
            if (term.kind === 'soret') {
                let qStar: string;
                if (typeof term.qStar === 'number' && Number.isFinite(term.qStar)) {
                    qStar = formatNumber(term.qStar);
                } else if (isCallableLike(term.qStar)) {
                    const descriptor = term.qStar as FestimCallableValue;
                    const args = descriptorArgs(term.qStar) ?? ['x', 't', 'T'];
                    qStar = `lambda ${args.join(', ')}: (${(descriptor.expr ?? '0.0').trim()})`;
                } else {
                    qStar = '0.0  # missing Q_star';
                }
                lines.push(
                    `${this.driftVar(term.id)} = F.SoretTerm(species=${species}, Q_star=${qStar}, subdomain=${subdomain})${nameComment}`
                );
            } else if (term.kind === 'electromigration') {
                const charge =
                    typeof term.charge === 'number' && Number.isFinite(term.charge) ? formatNumber(term.charge) : '0.0  # missing charge';
                const potential = formatValue(valueField(term, 'potential'), '0.0  # missing potential');
                lines.push(
                    `${this.driftVar(term.id)} = F.ElectromigrationTerm(species=${species}, charge=${charge}, potential=${potential}, subdomain=${subdomain})${nameComment}`
                );
            } else if (term.kind === 'stress') {
                const partialMolarVolume = valueField(term, 'partialMolarVolume', 'partial_molar_volume');
                const hydrostaticStress = valueField(term, 'hydrostaticStress', 'hydrostatic_stress');
                if (partialMolarVolume === undefined) {
                    lines.push(`# ${this.driftVar(term.id)} is missing the partial molar volume V_H; using 0.0`);
                }
                if (hydrostaticStress === undefined) {
                    lines.push(`# ${this.driftVar(term.id)} is missing the hydrostatic stress sigma_h; using 0.0`);
                }
                lines.push(
                    `${this.driftVar(term.id)} = F.StressDriftTerm(species=${species}, partial_molar_volume=${formatValue(partialMolarVolume, '0.0')}, hydrostatic_stress=${formatValue(hydrostaticStress, '0.0')}, subdomain=${subdomain})${nameComment}`
                );
            } else if (term.kind === 'advection') {
                const velocityRaw = valueField(term, 'velocity') as unknown;
                let velocity: string;
                const record =
                    typeof velocityRaw === 'object' && velocityRaw !== null ? (velocityRaw as Record<string, unknown>) : undefined;
                if (record !== undefined && record['kind'] === 'expression') {
                    const components = Array.isArray(record['components'])
                        ? (record['components'] as unknown[])
                              .filter((component): component is string => typeof component === 'string' && component.trim().length > 0)
                              .map((component) => component.trim())
                        : [];
                    if (components.length === 0) {
                        velocity = 'None  # missing spatial velocity components';
                    } else {
                        lines.push(`# Spatial velocity expression for ${this.driftVar(term.id)}`);
                        lines.push(
                            `velocity_space = dolfinx.fem.functionspace(${meshRef}, basix.ufl.element("Lagrange", ${meshRef}.topology.cell_name(), 2, shape=(${meshRef}.geometry.dim,)))`
                        );
                        lines.push('velocity = dolfinx.fem.Function(velocity_space)');
                        lines.push('# Broadcast each component so constant entries (0.0) match the coordinate shape');
                        lines.push(
                            `velocity.interpolate(lambda x: np.array([np.broadcast_to(component, x.shape[1]) for component in (${components.join(', ')})]))`
                        );
                        velocity = 'velocity';
                    }
                } else if (record !== undefined && (record['kind'] === 'fem-function' || record['kind'] === 'callable-t')) {
                    if (record['kind'] === 'fem-function') {
                        const filename = typeof record['filename'] === 'string' ? (record['filename'] as string) : '';
                        const rawCheckpoint = record['checkpoint'] as FestimCheckpointImport | undefined;
                        const checkpoint =
                            rawCheckpoint ??
                            (filename.trim().length > 0 ? { filename: filename.trim(), name: 'velocity', timestamp: 0 } : undefined);
                        if (checkpoint !== undefined && checkpoint.filename.trim().length > 0) {
                            const meshId = checkpoint.meshId ?? state.mesh[0]?.id;
                            velocity = this.velocityCheckpointCode(checkpoint, meshId);
                        } else {
                            velocity = `None  # fem.Function velocity from ${filename || 'upload'}; add a checkpoint file`;
                        }
                    } else {
                        const expr =
                            typeof record['expr'] === 'string' && (record['expr'] as string).trim().length > 0
                                ? (record['expr'] as string).trim()
                                : '0.0';
                        const vector = parseConstantVectorLiteral(expr);
                        velocity =
                            vector !== undefined
                                ? `lambda t: _festim_constant_velocity(${meshRef}, [${vector.map((value) => formatNumber(value)).join(', ')}])`
                                : `lambda t: (${expr})`;
                    }
                } else if (isCallableLike(velocityRaw)) {
                    const descriptor = velocityRaw as FestimCallableValue;
                    const expr = (descriptor.expr ?? '0.0').trim();
                    const vector = parseConstantVectorLiteral(expr);
                    velocity =
                        vector !== undefined
                            ? `lambda t: _festim_constant_velocity(${meshRef}, [${vector.map((value) => formatNumber(value)).join(', ')}])`
                            : `lambda t: (${expr})`;
                } else {
                    velocity = 'None  # missing velocity field';
                }
                lines.push(
                    `${this.driftVar(term.id)} = F.AdvectionTerm(velocity=${velocity}, subdomain=${subdomain}, species=${species})${nameComment}`
                );
                if (term.velocityMagnitude !== undefined && Number.isFinite(term.velocityMagnitude) && term.velocityMagnitude > 0) {
                    if (includeComments) {
                        lines.push(
                            `# Advection magnitude |v| ~ ${formatNumber(term.velocityMagnitude)} m/s; Pe = |v|h/D (refine where Pe is large)`
                        );
                    }
                }
            } else {
                lines.push(`# ${this.driftVar(term.id)} (${term.kind}) not supported`);
                lines.push(`${this.driftVar(term.id)} = None`);
            }
        }
        lines.push('');
        return lines;
    }

    /** All gas species (top-level collection plus inline enclosure species, deduplicated by id). */
    private allGasSpecies(state: FestimState): FestimGasSpecies[] {
        const seen = new Set<number>();
        const collected: FestimGasSpecies[] = [];
        for (const entry of state.gasSpecies ?? []) {
            if (!seen.has(entry.id)) {
                seen.add(entry.id);
                collected.push(entry);
            }
        }
        for (const enclosure of state.enclosures ?? []) {
            for (const entry of enclosure.species ?? []) {
                if (!seen.has(entry.id)) {
                    seen.add(entry.id);
                    collected.push(entry);
                }
            }
        }
        return collected;
    }

    /**
     * Generate the gas-species section (`F.GasSpecies` per pressure unknown).
     * @param state - The current {@link FestimState}.
     * @param includeComments - Whether to emit section comments.
     * @returns An array of code lines.
     */
    private generateGasSpeciesCode(state: FestimState, includeComments: boolean): string[] {
        const lines: string[] = [];
        const entries = this.allGasSpecies(state);
        if (includeComments) {
            lines.push('# Gas species');
        }
        if (entries.length === 0) {
            if (includeComments) {
                lines.push('# No gas species defined');
            }
            lines.push('');
            return lines;
        }
        for (const entry of entries) {
            const initialPressure =
                typeof entry.initialPressure === 'number' && Number.isFinite(entry.initialPressure)
                    ? formatNumber(entry.initialPressure)
                    : '0.0';
            lines.push(
                `${this.gasSpeciesVar(entry.id)} = F.GasSpecies(name=${formatString(entry.name)}, initial_pressure=${initialPressure})`
            );
        }
        lines.push('');
        return lines;
    }

    /** Format one opening inline (`F.Pump` / `F.Reservoir` / `F.PrescribedFlowRate` / `F.EnclosureConnection`). */
    private formatOpening(state: FestimState, opening: FestimOpening): string {
        const speciesRef = (speciesIds: number[] | undefined): string => {
            if (speciesIds === undefined || speciesIds.length === 0) {
                return 'None';
            }
            if (opening.kind === 'enclosure-connection') {
                const refs = speciesIds.map((id) => this.gasSpeciesVar(id)).join(', ');
                return `(${refs})`;
            }
            const refs = speciesIds.map((id) => this.gasSpeciesVar(id)).join(', ');
            return `[${refs}]`;
        };
        if (opening.kind === 'pump') {
            const args: string[] = [
                `pumping_speed=${formatScalarValue(valueField(opening, 'pumpingSpeed', 'pumping_speed'), '0.0  # missing pumping_speed')}`
            ];
            const speciesIds = valueField(opening, 'speciesIds', 'species_ids') as number[] | undefined;
            if (Array.isArray(speciesIds) && speciesIds.length > 0) {
                args.push(`species=${speciesRef(speciesIds)}`);
            }
            return `F.Pump(${args.join(', ')})`;
        }
        if (opening.kind === 'reservoir') {
            const args: string[] = [
                `conductance=${formatScalarValue(valueField(opening, 'conductance'), '0.0  # missing conductance')}`,
                `pressure=${formatScalarValue(valueField(opening, 'pressure'), '0.0  # missing pressure')}`
            ];
            const speciesIds = valueField(opening, 'speciesIds', 'species_ids') as number[] | undefined;
            if (Array.isArray(speciesIds) && speciesIds.length > 0) {
                args.push(`species=${speciesRef(speciesIds)}`);
            }
            return `F.Reservoir(${args.join(', ')})`;
        }
        if (opening.kind === 'prescribed-flow-rate') {
            const args: string[] = [
                `flow_rate=${formatScalarValue(valueField(opening, 'flowRate', 'flow_rate'), '0.0  # missing flow_rate')}`
            ];
            const speciesIds = valueField(opening, 'speciesIds', 'species_ids') as number[] | undefined;
            if (Array.isArray(speciesIds) && speciesIds.length > 0) {
                args.push(`species=${speciesRef(speciesIds)}`);
            }
            return `F.PrescribedFlowRate(${args.join(', ')})`;
        }
        const conductance = formatScalarValue(valueField(opening, 'conductance'), '0.0  # missing conductance');
        const connectionIds = valueField(opening, 'speciesIds', 'species_ids', 'species') as number[] | undefined;
        const refs =
            Array.isArray(connectionIds) && connectionIds.length > 0
                ? connectionIds.map((id) => this.gasSpeciesVar(id)).join(', ')
                : 'None, None';
        return `F.EnclosureConnection(conductance=${conductance}, species=(${refs}))`;
    }

    /**
     * Generate the enclosures section (`F.Enclosure` per gas enclosure).
     * @param state - The current {@link FestimState}.
     * @param includeComments - Whether to emit section comments.
     * @returns An array of code lines.
     */
    private generateEnclosureCode(state: FestimState, includeComments: boolean): string[] {
        const lines: string[] = [];
        const entries = state.enclosures ?? [];
        if (includeComments) {
            lines.push('# Enclosures');
            lines.push('# Enclosures host gas pressures in a real function space; the connection is declared once (mirrored at link time)');
        }
        if (entries.length === 0) {
            if (includeComments) {
                lines.push('# No enclosures defined');
            }
            lines.push('');
            return lines;
        }
        for (const enclosure of entries) {
            const volume = numericField(enclosure, 'volume');
            const speciesRefs: string[] = [];
            if (Array.isArray(enclosure.species)) {
                for (const species of enclosure.species) {
                    speciesRefs.push(this.gasSpeciesVar(species.id));
                }
            }
            if (Array.isArray(enclosure.speciesIds)) {
                for (const speciesId of enclosure.speciesIds) {
                    const ref = this.gasSpeciesVar(speciesId);
                    if (!speciesRefs.includes(ref)) {
                        speciesRefs.push(ref);
                    }
                }
            }
            const temperature = formatScalarValue(valueField(enclosure, 'temperature'), '0.0  # missing temperature');
            const args: string[] = [
                `volume=${volume !== undefined ? formatNumber(volume) : '0.0  # missing volume'}`,
                `species=[${speciesRefs.join(', ')}]`,
                `temperature=${temperature}`
            ];
            const dictPairs: Array<{ surfaceId: number; area: number }> = [];
            if (Array.isArray(enclosure.surfaces)) {
                for (const entry of enclosure.surfaces) {
                    const surfaceId = entry.surfaceId;
                    const area = numericField(entry, 'area');
                    if (Number.isInteger(surfaceId) && typeof area === 'number') {
                        dictPairs.push({ surfaceId, area });
                    }
                }
            }
            if (enclosure.surfaceAreas !== undefined && isRecordValue(enclosure.surfaceAreas)) {
                for (const [key, area] of Object.entries(enclosure.surfaceAreas)) {
                    const surfaceId = Number(key);
                    if (Number.isInteger(surfaceId) && typeof area === 'number') {
                        dictPairs.push({ surfaceId, area });
                    }
                }
            }
            const listIds: number[] = [];
            if (Array.isArray(enclosure.surfaceIds)) {
                for (const surfaceId of enclosure.surfaceIds) {
                    if (Number.isInteger(surfaceId)) {
                        listIds.push(surfaceId);
                    }
                }
            }
            if (Array.isArray(enclosure.surfaces)) {
                for (const entry of enclosure.surfaces) {
                    if (Number.isInteger(entry.surfaceId) && numericField(entry, 'area') === undefined) {
                        listIds.push(entry.surfaceId);
                    }
                }
            }
            if (dictPairs.length > 0) {
                const items = dictPairs.map((entry) => `${this.surfaceVar(entry.surfaceId)}: ${formatNumber(entry.area)}`).join(', ');
                args.push(`surfaces={${items}}`);
            } else if (listIds.length > 0) {
                const refs = [...new Set(listIds)].map((id) => this.surfaceVar(id)).join(', ');
                args.push(`surfaces=[${refs}]`);
            }
            if (Array.isArray(enclosure.openings) && enclosure.openings.length > 0) {
                const refs = enclosure.openings.map((opening) => this.formatOpening(state, opening)).join(', ');
                args.push(`openings=[${refs}]`);
            }
            const gasConstant = valueField(enclosure, 'gasConstant', 'gas_constant');
            args.push(`gas_constant=${gasConstant === 'R' ? 'F.R' : 'F.k_B_SI'}`);
            if (enclosure.name !== undefined) {
                args.push(`name=${formatString(enclosure.name)}`);
            }
            lines.push(`${this.enclosureVar(enclosure.id)} = F.Enclosure(${args.join(', ')})`);
        }
        lines.push('');
        return lines;
    }

    /**
     * Generate the interfaces section (`F.Interface` / `F.InterfaceReaction`).
     * @param state - The current {@link FestimState}.
     * @param includeComments - Whether to emit section comments.
     * @returns An array of code lines.
     */
    private generateInterfaceCode(state: FestimState, includeComments: boolean): string[] {
        const lines: string[] = [];
        const entries = state.interfaces ?? [];
        if (includeComments) {
            lines.push('# Interfaces');
        }
        if (entries.length === 0) {
            if (includeComments) {
                lines.push('# No interfaces defined');
            }
            lines.push('');
            return lines;
        }
        for (const entry of entries) {
            const subdomains = (entry.subdomains ?? []).map((id) => this.volumeVar(id)).join(', ');
            const isReaction = entry.mode === 'reaction' || entry.kPlus !== undefined || entry.kMinus !== undefined;
            if (isReaction) {
                const reactants = (entry.reactants ?? []).map((id) => this.speciesVar(id)).join(', ');
                const products = (entry.products ?? []).map((id) => this.speciesVar(id)).join(', ');
                const args: string[] = [
                    `id=${entry.id}`,
                    `subdomains=[${subdomains}]`,
                    `k_plus=${formatNumber(entry.kPlus ?? 0)}`,
                    `k_minus=${formatNumber(entry.kMinus ?? 0)}`,
                    `reactants=[${reactants}]`
                ];
                if (products !== '') {
                    args.push(`products=[${products}]`);
                }
                lines.push(`${this.interfaceVar(entry.id)} = F.InterfaceReaction(${args.join(', ')})`);
            } else {
                const method = entry.method === 'nitsche' ? 'F.InterfaceMethod.nitsche' : 'F.InterfaceMethod.penalty';
                const penalty = entry.penaltyTerm !== undefined ? formatNumber(entry.penaltyTerm) : '10.0';
                lines.push(
                    `${this.interfaceVar(entry.id)} = F.Interface(id=${entry.id}, subdomains=[${subdomains}], penalty_term=${penalty}, method=${method})`
                );
            }
        }
        lines.push('');
        return lines;
    }

    /**
     * Generate the problem section.
     * @param state - The current {@link FestimState}.
     * @param includeComments - Whether to emit section comments.
     * @returns An array of code lines.
     */
    private generateProblemCode(state: FestimState, includeComments: boolean): string[] {
        const lines: string[] = [];
        if (includeComments) {
            lines.push('# Problem');
        }
        const meshRef = state.mesh.length > 0 ? this.meshVar(state.mesh[0].id) : 'None';
        // Boundary conditions reference surface subdomains, so the problem must
        // receive both namespaces in the same volume-then-surface order as the
        // heat model; volume-only registration leaves the facet tags undefined.
        const subdomains = [
            ...state.subdomains.filter((entry) => entry.kind === 'volume').map((entry) => this.volumeVar(entry.id)),
            ...state.subdomains.filter((entry) => entry.kind === 'surface').map((entry) => this.surfaceVar(entry.id))
        ];
        const species = state.species.map((entry) => this.speciesVar(entry.id));
        const sources = state.sources.filter((entry) => entry.kind === 'particle').map((entry) => this.sourceVar(entry.id));
        const supportedBcKinds = new Set<string>([
            'fixed-concentration',
            'fixed-temperature',
            'particle-flux',
            'heat-flux',
            'henry',
            'sievert',
            'outflow',
            'surface-reaction'
        ]);
        const boundaryConditions = state.boundaryConditions
            .filter((entry) => supportedBcKinds.has(entry.kind))
            .filter((entry) => entry.kind !== 'fixed-temperature' && entry.kind !== 'heat-flux')
            .map((entry) => this.boundaryVar(entry.id));
        const args: string[] = [`mesh=${meshRef}`, `subdomains=[${subdomains.join(', ')}]`, `species=[${species.join(', ')}]`];
        const reactions = this.expandedReactionVars(state);
        if (reactions.length > 0) {
            args.push(`reactions=[${reactions.join(', ')}]`);
        }
        args.push(`sources=[${sources.join(', ')}]`);
        if (state.initialConditions.length > 0) {
            args.push(`initial_conditions=[${state.initialConditions.map((entry) => this.initialConditionVar(entry.id)).join(', ')}]`);
        }
        args.push(`boundary_conditions=[${boundaryConditions.join(', ')}]`);
        const traps = this.expandedTrapVars(state);
        if (traps.length > 0) {
            args.push(`traps=[${traps.join(', ')}]`);
        }
        const driftVars = this.allDriftTerms(state).map((entry) => this.driftVar(entry.id));
        if (driftVars.length > 0) {
            args.push(`drift_terms=[${driftVars.join(', ')}]`);
        }
        const petscOptions = formatPetscOptionsArgument(state.settings.petscOptions);
        if (petscOptions !== undefined) {
            args.push(petscOptions);
        }
        const problemKind = state.problemKind ?? 'continuous';
        if (problemKind !== 'discontinuous' && state.settings.elementImmobile !== undefined) {
            args.push(`element_immobile=${formatString(state.settings.elementImmobile)}`);
        }
        const problemClass = problemKind === 'discontinuous' ? 'F.HydrogenTransportProblemDiscontinuous' : 'F.HydrogenTransportProblem';
        lines.push(`model = ${problemClass}(${args.join(', ')})`);
        const enclosureRefs = (state.enclosures ?? []).map((entry) => this.enclosureVar(entry.id));
        if (enclosureRefs.length > 0) {
            lines.push(`model.enclosures = [${enclosureRefs.join(', ')}]`);
        }
        const interfaceRefs = (state.interfaces ?? []).map((entry) => this.interfaceVar(entry.id));
        if (interfaceRefs.length > 0) {
            lines.push(`model.interfaces = [${interfaceRefs.join(', ')}]`);
        }
        lines.push('');
        return lines;
    }

    /**
     * Generate the temperature section.
     * @param state - The current {@link FestimState}.
     * @param includeComments - Whether to emit section comments.
     * @returns An array of code lines.
     */
    private generateTemperatureCode(state: FestimState, includeComments: boolean): string[] {
        const lines: string[] = [];
        if (includeComments) {
            lines.push('# Temperature');
        }
        const temperature = state.temperature[0];
        if (temperature === undefined) {
            lines.push('# No temperature defined');
            lines.push('');
            return lines;
        }
        if (temperature.kind === 'constant') {
            const value =
                typeof temperature.value === 'number' && Number.isFinite(temperature.value) ? formatNumber(temperature.value) : '0.0';
            lines.push(`model.temperature = ${value}`);
        } else if (temperature.kind === 'xt' || temperature.kind === 'expression') {
            const args = Array.isArray(temperature.args) && temperature.args.length > 0 ? temperature.args.join(', ') : 'x, t';
            if (includeComments) {
                lines.push(
                    args.includes('x')
                        ? '# x-dependent temperature uses ufl operators (not numpy / Python if)'
                        : '# time-dependent temperature expression (Python conditional is evaluated per step)'
                );
            }
            const expr = temperature.expr ?? '300.0';
            lines.push(`model.temperature = lambda ${args}: (${expr})`);
        } else if (temperature.kind === 'conditional') {
            lines.push('# conditional temperature uses ufl.conditional for spatial steps');
            const args = Array.isArray(temperature.args) && temperature.args.length > 0 ? temperature.args.join(', ') : 'x, t';
            const expr = temperature.expr ?? 'ufl.conditional(x[0] > 0, 300.0, 300.0)';
            lines.push(`model.temperature = lambda ${args}: (${expr})`);
        } else if (temperature.kind === 'checkpoint') {
            const checkpoint = this.temperatureCheckpoint(temperature);
            if (checkpoint !== undefined && checkpoint.filename.trim().length > 0) {
                lines.push(`model.temperature = ${this.checkpointCode(checkpoint)}`);
            } else {
                lines.push(
                    `model.temperature = F.read_function_from_file(filename=${formatString(temperature.file ?? '')}, name="f", timestamp=0)`
                );
            }
        } else if (temperature.kind === 'heat-handoff') {
            lines.push('model.temperature = heat_model.u  # steady handoff (same mesh)');
        } else {
            lines.push('# Temperature kind not supported');
        }
        lines.push('');
        return lines;
    }

    /**
     * Build the `F.Stepsize` expression for the settings section.
     * @param state - The current {@link FestimState}.
     * @param settings - Solver settings.
     * @returns The constructor expression, or undefined when no stepsize is authored.
     */
    private stepsizeCode(state: FestimState, settings: FestimSettings): string | undefined {
        const stepsize = settings.stepsize;
        if (stepsize === undefined || typeof stepsize.initialValue !== 'number') {
            return undefined;
        }
        const args = [`initial_value=${formatNumber(stepsize.initialValue)}`];
        if (isFiniteNumberLocal(stepsize.growthFactor)) {
            args.push(`growth_factor=${formatNumber(stepsize.growthFactor)}`);
        }
        if (isFiniteNumberLocal(stepsize.cutbackFactor)) {
            args.push(`cutback_factor=${formatNumber(stepsize.cutbackFactor)}`);
        }
        if (isFiniteNumberLocal(stepsize.targetNbIterations)) {
            args.push(`target_nb_iterations=${stepsize.targetNbIterations}`);
        }
        if (stepsize.maxStepsize !== undefined) {
            const maxStepsize = formatScalarValue(stepsize.maxStepsize, '');
            if (maxStepsize.length > 0) {
                args.push(`max_stepsize=${maxStepsize}`);
            }
        }
        const milestones = mergeFestimMilestones(stepsize, state.exports);
        if (milestones.length > 0) {
            args.push(`milestones=[${milestones.map((milestone) => formatNumber(milestone)).join(', ')}]`);
        }
        if (isFiniteNumberLocal(stepsize.milestoneTolerance)) {
            args.push(`milestone_tolerance=${formatNumber(stepsize.milestoneTolerance)}`);
        }
        return `F.Stepsize(${args.join(', ')})`;
    }

    /**
     * Generate the settings section.
     * @param state - The current {@link FestimState}.
     * @param includeComments - Whether to emit section comments.
     * @returns An array of code lines.
     */
    private generateSettingsCode(state: FestimState, includeComments: boolean): string[] {
        const lines: string[] = [];
        if (includeComments) {
            lines.push('# Settings');
        }
        const settings = state.settings;
        const exportTimeAtol =
            typeof settings.exportTimeAtol === 'number' && Number.isFinite(settings.exportTimeAtol) ? settings.exportTimeAtol : 0;
        const exportTimeRtol =
            typeof settings.exportTimeRtol === 'number' && Number.isFinite(settings.exportTimeRtol) ? settings.exportTimeRtol : 1e-5;
        const args: string[] = [
            `atol=${formatScalarValue(settings.atol, '1e10')}`,
            `rtol=${formatScalarValue(settings.rtol, '1e-10')}`,
            `max_iterations=${settings.maxIterations}`,
            `transient=${settings.transient ? 'True' : 'False'}`,
            `element_degree=${settings.elementDegree}`,
            `convergence_criterion=${formatString(settings.convergenceCriterion)}`
        ];
        // FESTIM defaults match these values; omit them so older 2.2 builds without
        // the keyword still run an unmodified case.
        if (exportTimeAtol !== 0) {
            args.push(`export_time_atol=${formatNumber(exportTimeAtol)}`);
        }
        if (exportTimeRtol !== 1e-5) {
            args.push(`export_time_rtol=${formatNumber(exportTimeRtol)}`);
        }
        if (settings.transient) {
            if (typeof settings.finalTime === 'number' && Number.isFinite(settings.finalTime)) {
                args.push(`final_time=${formatNumber(settings.finalTime)}`);
            }
            const stepsize = this.stepsizeCode(state, settings);
            if (stepsize !== undefined) {
                args.push(`stepsize=${stepsize}`);
            }
        }
        lines.push(`model.settings = F.Settings(${args.join(', ')})`);
        if (settings.transient) {
            lines.push('# model.settings.stepsize milestones merge authored times and export times (sorted, unique)');
        }
        const logLevel = (settings as { logLevel?: string }).logLevel;
        if (logLevel === 'INFO' || logLevel === 'DEBUG') {
            lines.push('import dolfinx.log');
            lines.push(`dolfinx.log.set_log_level(dolfinx.log.LogLevel.${logLevel})`);
        }
        if (includeComments) {
            lines.push('# Solver troubleshooting: SNES diverge -> reduce dt / refine mesh; zero solution -> check atol (start 1e10/1e-10)');
        }
        lines.push('');
        return lines;
    }

    /**
     * Generate the exports section.
     * @param state - The current {@link FestimState}.
     * @param includeComments - Whether to emit section comments.
     * @param target - Problem whose `exports` list receives the definitions.
     * @returns An array of code lines.
     */
    private generateExportCode(state: FestimState, includeComments: boolean, target: 'model' | 'heat_model' = 'model'): string[] {
        const lines: string[] = [];
        if (includeComments) {
            lines.push('# Exports');
        }
        const entries = target === 'heat_model' ? state.exports.filter((exp) => isHeatExportKind(exp.kind)) : state.exports;
        if (entries.length === 0) {
            if (target === 'model') {
                lines.push('# No exports defined');
                lines.push('model.exports = []');
            } else if (includeComments) {
                lines.push('# No temperature or custom-field exports for the heat model');
            }
            lines.push('');
            return lines;
        }
        const refs: string[] = [];
        for (const exp of entries) {
            const field = exp.speciesId !== undefined && Number.isInteger(exp.speciesId) ? this.speciesVar(exp.speciesId) : 'None';
            const subdomain =
                exp.subdomainId !== undefined && Number.isInteger(exp.subdomainId) ? this.volumeVar(exp.subdomainId) : undefined;
            const volumeId = numericField(exp, 'volumeId', 'volume_id') ?? exp.subdomainId;
            const volume = volumeId !== undefined && Number.isInteger(volumeId) ? this.volumeVar(volumeId) : undefined;
            const surfaceId = numericField(exp, 'surfaceId', 'surface_id') ?? exp.subdomainId;
            const surface = surfaceId !== undefined && Number.isInteger(surfaceId) ? this.surfaceVar(surfaceId) : undefined;
            const normalized = normalizeExportKind(exp.kind);
            if (
                normalized === 'totalvolume' ||
                normalized === 'averagevolume' ||
                normalized === 'maximumvolume' ||
                normalized === 'minimumvolume'
            ) {
                const className =
                    normalized === 'totalvolume'
                        ? 'TotalVolume'
                        : normalized === 'averagevolume'
                          ? 'AverageVolume'
                          : normalized === 'maximumvolume'
                            ? 'MaximumVolume'
                            : 'MinimumVolume';
                const snake =
                    normalized === 'totalvolume'
                        ? 'total_volume'
                        : normalized === 'averagevolume'
                          ? 'average_volume'
                          : normalized === 'maximumvolume'
                            ? 'maximum_volume'
                            : 'minimum_volume';
                const filename = exp.filename ?? `${snake}_${exp.id}.csv`;
                const firstVolume = state.subdomains.find((subdomain) => subdomain.kind === 'volume');
                const volumeRef = volume ?? (firstVolume !== undefined ? this.volumeVar(firstVolume.id) : undefined);
                if (volumeRef === undefined) {
                    lines.push(`# export_${exp.id}: no volume subdomain; ${className} skipped`);
                    continue;
                }
                const args = [`field=${field}`, `volume=${volumeRef}`, `filename=${formatString(filename)}`];
                lines.push(`${this.exportVar(exp.id)} = F.${className}(${args.join(', ')})`);
                refs.push(this.exportVar(exp.id));
            } else if (
                normalized === 'surfaceflux' ||
                normalized === 'totalsurface' ||
                normalized === 'averagesurface' ||
                normalized === 'maximumsurface' ||
                normalized === 'minimumsurface'
            ) {
                const className =
                    normalized === 'surfaceflux'
                        ? 'SurfaceFlux'
                        : normalized === 'totalsurface'
                          ? 'TotalSurface'
                          : normalized === 'averagesurface'
                            ? 'AverageSurface'
                            : normalized === 'maximumsurface'
                              ? 'MaximumSurface'
                              : 'MinimumSurface';
                const snake =
                    normalized === 'surfaceflux'
                        ? 'surface_flux'
                        : normalized === 'totalsurface'
                          ? 'total_surface'
                          : normalized === 'averagesurface'
                            ? 'average_surface'
                            : normalized === 'maximumsurface'
                              ? 'maximum_surface'
                              : 'minimum_surface';
                const filename = exp.filename ?? `${snake}_${exp.id}.csv`;
                const args = [`field=${field}`, `surface=${surface ?? 'None'}`, `filename=${formatString(filename)}`];
                lines.push(`${this.exportVar(exp.id)} = F.${className}(${args.join(', ')})`);
                refs.push(this.exportVar(exp.id));
            } else if (normalized === 'customquantity') {
                const filename = exp.filename ?? `custom_quantity_${exp.id}.csv`;
                const params = Array.isArray(exp.customArgs) && exp.customArgs.length > 0 ? exp.customArgs.join(', ') : '**kwargs';
                const expr = exp.expression ?? '0.0';
                const args: string[] = [`expr=lambda ${params}: (${expr})`];
                if (volume !== undefined) {
                    args.push(`subdomain=${volume}`);
                }
                const title = exp.title !== undefined && exp.title.trim().length > 0 ? exp.title : (exp.name ?? 'custom');
                args.push(`title=${formatString(title)}`);
                args.push(`filename=${formatString(filename)}`);
                lines.push(`${this.exportVar(exp.id)} = F.CustomQuantity(${args.join(', ')})`);
                refs.push(this.exportVar(exp.id));
            } else if (normalized === 'customfieldexport') {
                const filename = exp.filename ?? `custom_field_${exp.id}.vtkhdf`;
                const params = Array.isArray(exp.customArgs) && exp.customArgs.length > 0 ? exp.customArgs.join(', ') : 'x, t, T';
                const expr = exp.expression ?? '0.0';
                const args: string[] = [`filename=${formatString(filename)}`, `expression=lambda ${params}: (${expr})`];
                if (exp.format !== undefined) {
                    args.push(`format='${exp.format}'`);
                }
                if (subdomain !== undefined) {
                    args.push(`subdomain=${subdomain}`);
                }
                const timesArg = this.exportTimesArg(exp.times);
                if (timesArg !== undefined) {
                    args.push(timesArg);
                }
                const backendArg = this.checkpointBackendArg(exp);
                if (backendArg !== undefined) {
                    args.push(backendArg);
                }
                lines.push(`${this.exportVar(exp.id)} = F.CustomFieldExport(${args.join(', ')})`);
                refs.push(this.exportVar(exp.id));
            } else if (normalized === 'reactionrateexport') {
                const reaction =
                    exp.reactionId !== undefined && Number.isInteger(exp.reactionId) ? this.reactionVar(exp.reactionId) : 'None';
                const filename = exp.filename ?? `reaction_rate_${exp.id}.vtkhdf`;
                const args: string[] = [
                    `reaction=${reaction}`,
                    `direction=${formatString(exp.direction ?? 'both')}`,
                    `filename=${formatString(filename)}`
                ];
                if (exp.format !== undefined) {
                    args.push(`format='${exp.format}'`);
                }
                if (subdomain !== undefined) {
                    args.push(`subdomain=${subdomain}`);
                }
                const timesArg = this.exportTimesArg(exp.times);
                if (timesArg !== undefined) {
                    args.push(timesArg);
                }
                const backendArg = this.checkpointBackendArg(exp);
                if (backendArg !== undefined) {
                    args.push(backendArg);
                }
                lines.push(`${this.exportVar(exp.id)} = F.ReactionRateExport(${args.join(', ')})`);
                refs.push(this.exportVar(exp.id));
            } else if (normalized === 'gaspressure') {
                const gasVar = this.resolveGasPressureExportVar(state, exp);
                const filename = exp.filename ?? 'gas_pressure.csv';
                if (gasVar !== undefined) {
                    lines.push(`${this.exportVar(exp.id)} = F.GasPressure(field=${gasVar}, filename=${formatString(filename)})`);
                    refs.push(this.exportVar(exp.id));
                } else {
                    lines.push(`# export_${exp.id} (GasPressure) needs a gas species in an enclosure`);
                    lines.push(`${this.exportVar(exp.id)} = None`);
                }
            } else if (normalized === 'profile1d') {
                const args: string[] = [`field=${field}`];
                if (subdomain !== undefined) {
                    args.push(`subdomain=${subdomain}`);
                }
                const timesArg = this.exportTimesArg(exp.times);
                if (timesArg !== undefined) {
                    args.push(timesArg);
                }
                lines.push(`${this.exportVar(exp.id)} = F.Profile1DExport(${args.join(', ')})`);
                refs.push(this.exportVar(exp.id));
            } else if (normalized === 'speciesexport') {
                const filename = exp.filename ?? `species_${exp.id}.vtkhdf`;
                const args: string[] = [`field=${field}`, `filename=${formatString(filename)}`, `format='${exp.format ?? 'vtkhdf'}'`];
                if (subdomain !== undefined) {
                    args.push(`subdomain=${subdomain}`);
                }
                const timesArg = this.exportTimesArg(exp.times);
                if (timesArg !== undefined) {
                    args.push(timesArg);
                }
                const backendArg = this.checkpointBackendArg(exp);
                if (backendArg !== undefined) {
                    args.push(backendArg);
                }
                lines.push(`${this.exportVar(exp.id)} = F.SpeciesExport(${args.join(', ')})`);
                refs.push(this.exportVar(exp.id));
            } else if (normalized === 'temperatureexport') {
                const filename = exp.filename ?? `temperature_${exp.id}.vtkhdf`;
                const args: string[] = [`filename=${formatString(filename)}`, `format='${exp.format ?? 'vtkhdf'}'`];
                const timesArg = this.exportTimesArg(exp.times);
                if (timesArg !== undefined) {
                    args.push(timesArg);
                }
                const backendArg = this.checkpointBackendArg(exp);
                if (backendArg !== undefined) {
                    args.push(backendArg);
                }
                lines.push(`${this.exportVar(exp.id)} = F.TemperatureExport(${args.join(', ')})`);
                refs.push(this.exportVar(exp.id));
            } else {
                lines.push(`# export_${exp.id} (${exp.kind}) not supported`);
                lines.push(`${this.exportVar(exp.id)} = None`);
            }
        }
        lines.push(`${target}.exports = [${refs.join(', ')}]`);
        lines.push('');
        return lines;
    }

    /**
     * Generate the standalone heat-only `heat_model.py` script.
     * @param stateOrRequest - State, or a request wrapping the state and options.
     * @returns The generated Python code as a single string.
     */
    generateHeatModel(stateOrRequest: FestimState | FestimPythonExportRequest): string {
        const { state, includeComments, includeShebang } = this.resolveOptions(stateOrRequest);
        const lines: string[] = [];
        if (includeShebang) {
            lines.push('#!/usr/bin/env python3');
            lines.push('');
        }
        if (includeComments) {
            lines.push('# FESTIM project - generated heat model');
            lines.push(`# Project: ${state.metadata.name}`);
            lines.push('');
        }
        lines.push('import festim as F');
        if (this.needsUfl(state)) {
            lines.push('import ufl');
        }
        if (this.needsNumpy(state)) {
            lines.push('import numpy as np');
        }
        lines.push('');
        lines.push(...this.generateMeshCode(state, includeComments));
        lines.push(...this.generateSubdomainCode(state, includeComments));
        lines.push(...this.generateMaterialCode(state, includeComments));
        lines.push(...this.generateMaterialBindingCode(state, includeComments));
        lines.push(...this.generateSourceCode(state, includeComments));
        lines.push(...this.generateInitialConditionCode(state, includeComments));
        lines.push(...this.generateBoundaryConditionCode(state, includeComments));
        const meshRef = state.mesh.length > 0 ? this.meshVar(state.mesh[0].id) : 'None';
        // Boundary conditions reference surface subdomains, so the heat problem
        // must receive both namespaces in the same volume-then-surface order as
        // the hydrogen problem.
        const subdomains = [
            ...state.subdomains.filter((entry) => entry.kind === 'volume').map((entry) => this.volumeVar(entry.id)),
            ...state.subdomains.filter((entry) => entry.kind === 'surface').map((entry) => this.surfaceVar(entry.id))
        ];
        const heatSources = state.sources.filter((entry) => entry.kind === 'heat').map((entry) => this.sourceVar(entry.id));
        const heatBcs = state.boundaryConditions
            .filter((entry) => entry.kind === 'fixed-temperature' || entry.kind === 'heat-flux')
            .map((entry) => this.boundaryVar(entry.id));
        const temperatureIc = state.initialConditions.find((entry) => entry.kind === 'temperature');
        const heatEntry = state.heatProblem[0];
        // Prefer the nested heat settings. Older/tab-authored entries only carry
        // transient/finalTime at the entry level; merge those over the project
        // settings instead of silently ignoring them.
        const heatSettings =
            heatEntry?.settings ??
            ({
                ...state.settings,
                ...(heatEntry?.transient !== undefined ? { transient: heatEntry.transient } : {}),
                ...(heatEntry?.finalTime !== undefined ? { finalTime: heatEntry.finalTime } : {})
            } satisfies typeof state.settings);
        const heatArgs: string[] = [
            `mesh=${meshRef}`,
            `subdomains=[${subdomains.join(', ')}]`,
            `sources=[${heatSources.join(', ')}]`,
            `boundary_conditions=[${heatBcs.join(', ')}]`
        ];
        if (temperatureIc !== undefined) {
            heatArgs.push(`initial_condition=${this.initialConditionVar(temperatureIc.id)}`);
        }
        if (heatSettings !== undefined) {
            const heatExportTimeAtol =
                typeof heatSettings.exportTimeAtol === 'number' && Number.isFinite(heatSettings.exportTimeAtol)
                    ? heatSettings.exportTimeAtol
                    : 0;
            const heatExportTimeRtol =
                typeof heatSettings.exportTimeRtol === 'number' && Number.isFinite(heatSettings.exportTimeRtol)
                    ? heatSettings.exportTimeRtol
                    : 1e-5;
            const heatSettingsArgs = [
                `atol=${formatScalarValue(heatSettings.atol, '1e10')}`,
                `rtol=${formatScalarValue(heatSettings.rtol, '1e-10')}`,
                `max_iterations=${heatSettings.maxIterations}`,
                `transient=${heatSettings.transient ? 'True' : 'False'}`
            ];
            if (heatSettings.transient && typeof heatSettings.finalTime === 'number' && Number.isFinite(heatSettings.finalTime)) {
                heatSettingsArgs.push(`final_time=${formatNumber(heatSettings.finalTime)}`);
            }
            heatSettingsArgs.push('element_degree=1', `convergence_criterion=${formatString(heatSettings.convergenceCriterion)}`);
            if (heatExportTimeAtol !== 0) {
                heatSettingsArgs.push(`export_time_atol=${formatNumber(heatExportTimeAtol)}`);
            }
            if (heatExportTimeRtol !== 1e-5) {
                heatSettingsArgs.push(`export_time_rtol=${formatNumber(heatExportTimeRtol)}`);
            }
            heatArgs.push(`settings=F.Settings(${heatSettingsArgs.join(', ')})`);
        }
        if (includeComments) {
            lines.push('# HeatTransferProblem element degree is hard-coded to 1 (read-only)');
        }
        lines.push(`heat_model = F.HeatTransferProblem(${heatArgs.join(', ')})`);
        if (heatSettings?.transient === true) {
            const stepsize = this.stepsizeCode(state, heatSettings);
            if (stepsize !== undefined) {
                lines.push(`heat_model.settings.stepsize = ${stepsize}`);
            }
        }
        lines.push('');
        lines.push(...this.generateExportCode(state, includeComments, 'heat_model'));
        if (includeComments) {
            lines.push('# Run');
        }
        lines.push('heat_model.initialise()');
        lines.push('heat_model.run()');
        lines.push('');
        return lines.join('\n');
    }

    /**
     * Generate the standalone coupled `coupled_model.py` script (heat +
     * hydrogen problems with temperature transfer).
     * @param stateOrRequest - State, or a request wrapping the state and options.
     * @returns The generated Python code as a single string.
     */
    generateCoupledModel(stateOrRequest: FestimState | FestimPythonExportRequest): string {
        const { state, includeComments, includeShebang } = this.resolveOptions(stateOrRequest);
        const lines: string[] = [];
        if (includeShebang) {
            lines.push('#!/usr/bin/env python3');
            lines.push('');
        }
        if (includeComments) {
            lines.push('# FESTIM project - generated coupled heat + hydrogen model');
            lines.push(`# Project: ${state.metadata.name}`);
            lines.push('');
        }
        lines.push('import festim as F');
        if (this.needsUfl(state)) {
            lines.push('import ufl');
        }
        if (this.needsNumpy(state)) {
            lines.push('import numpy as np');
        }
        lines.push('');
        lines.push(...this.generateMeshCode(state, includeComments));
        lines.push(...this.generateGasSpeciesCode(state, includeComments));
        lines.push(...this.generateEnclosureCode(state, includeComments));
        const meshRef = state.mesh.length > 0 ? this.meshVar(state.mesh[0].id) : 'None';
        const subdomains = [
            ...state.subdomains.filter((entry) => entry.kind === 'volume').map((entry) => this.volumeVar(entry.id)),
            ...state.subdomains.filter((entry) => entry.kind === 'surface').map((entry) => this.surfaceVar(entry.id))
        ];
        const heatSources = state.sources.filter((entry) => entry.kind === 'heat').map((entry) => this.sourceVar(entry.id));
        const heatBcs = state.boundaryConditions
            .filter((entry) => entry.kind === 'fixed-temperature' || entry.kind === 'heat-flux')
            .map((entry) => this.boundaryVar(entry.id));
        const temperatureIc = state.initialConditions.find((entry) => entry.kind === 'temperature');
        const heatArgs: string[] = [
            `mesh=${meshRef}`,
            `subdomains=[${subdomains.join(', ')}]`,
            `sources=[${heatSources.join(', ')}]`,
            `boundary_conditions=[${heatBcs.join(', ')}]`
        ];
        if (temperatureIc !== undefined) {
            heatArgs.push(`initial_condition=${this.initialConditionVar(temperatureIc.id)}`);
        }
        lines.push(`heat_model = F.HeatTransferProblem(${heatArgs.join(', ')})`);
        lines.push(...this.generateProblemCode(state, includeComments));
        const coupled = state.coupledProblem[0];
        const nonMatching = coupled?.nonMatchingMeshes === true;
        if (nonMatching) {
            lines.push('model.temperature = F.nmm_interpolate(heat_model.u, heat_model.mesh, model.mesh)  # non-matching meshes');
        } else {
            lines.push('model.temperature = heat_model.u  # matching meshes');
        }
        lines.push(...this.generateSettingsCode(state, includeComments));
        lines.push(...this.generateExportCode(state, includeComments));
        if (includeComments) {
            lines.push('# Coupled step uses dt = min(dt_heat, dt_hydrogen) with equal final times');
        }
        lines.push(
            `coupled = F.CoupledTransientHeatTransferHydrogenTransport(heat=heat_model, hydrogen=model, non_matching_meshes=${nonMatching ? 'True' : 'False'})`
        );
        if (includeComments) {
            lines.push('# Run');
        }
        lines.push('coupled.initialise()');
        lines.push('coupled.run()');
        lines.push('');
        return lines.join('\n');
    }
}
