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
 * 1D permeation UI state helpers.
 *
 * Pure helpers shared by the dashboard tabs: native 1D permeation field
 * access (subdomain borders/positions, source and boundary-condition values,
 * export kinds), vertex presets, time-only expression validation, CSV
 * parsing, and small numeric formatters. The helpers read and write the
 * stable project fields and never solve physics; code generation and runs
 * go through the backend services.
 *
 * Extended (full-physics) shapes live below as `Festim*Ext` interfaces. They
 * describe the stable codegen integration fields the dashboard authors for
 * multi-material transport, traps/reactions, heat, and the full export suite.
 * The schema module owns the canonical types; these interfaces are the UI
 * integration surface and survive extra fields through JSON state copies.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import type {
    FestimBCValue,
    FestimBoundaryCondition,
    FestimCallableValue,
    FestimDriftTerm,
    FestimEnclosure,
    FestimExport,
    FestimGasSpecies,
    FestimHeatProblem,
    FestimImplicitSpecies,
    FestimInitialCondition,
    FestimInterface,
    FestimLocator,
    FestimMaterial,
    FestimMesh,
    FestimOpening,
    FestimPressureValue,
    FestimReaction,
    FestimRegionLink,
    FestimSource,
    FestimState,
    FestimSubdomain,
    FestimTemperatureDefinition,
    FestimTrap,
    FestimVelocityField
} from '../../../../common/festim-state-schema';
import { nearDuplicateFestimExportTimes, normalizeFestimExportTimes, volumeSubdomainIds } from '../../../../common/festim-state-schema';

// ============================================================================
// 1D permeation field access (native schema fields)
// ============================================================================

/** Value descriptor for a boundary-condition magnitude (native schema type). */
export type FestimValueDescriptor = FestimBCValue;

/** Identity accessor (the 1D fields are native schema fields). */
export function asBoundaryCondition(entry: FestimBoundaryCondition): FestimBoundaryCondition {
    return entry;
}

/** Identity accessor (the 1D fields are native schema fields). */
export function asSource(entry: FestimSource): FestimSource {
    return entry;
}

/** Identity accessor (the 1D fields are native schema fields). */
export function asSubdomain(entry: FestimSubdomain): FestimSubdomain {
    return entry;
}

/** Identity accessor (the 1D fields are native schema fields). */
export function asExport(entry: FestimExport): FestimExport {
    return entry;
}

/** Smallest unused positive integer id for a collection. */
export function nextId(entries: ReadonlyArray<{ id: number }>): number {
    let candidate = 1;
    const used = new Set(entries.map((entry) => entry.id));
    while (used.has(candidate)) {
        candidate += 1;
    }
    return candidate;
}

/** Whether a boundary value is a time-only callable descriptor. */
export function isTCallableValue(value: FestimBCValue | undefined): boolean {
    return value !== undefined && typeof value === 'object' && (value as { kind?: unknown }).kind === 'tCallable';
}

/** Display a boundary value as a constant/`t`-only pick (`constant` vs `t-only`). */
export function valueKindPick(value: FestimBCValue | undefined): 'constant' | 't-only' {
    return isTCallableValue(value) ? 't-only' : 'constant';
}

/** Read the constant magnitude of a boundary value (falls back when callable). */
export function readConstantValue(value: FestimBCValue | undefined, fallbackConstant: number): number {
    return typeof value === 'number' ? value : fallbackConstant;
}

/** Read the `t`-only expression of a boundary value (empty when constant). */
export function readCallableExpression(value: FestimBCValue | undefined): string {
    return isTCallableValue(value) ? (value as { expr: string }).expr : '';
}

/** Validate a time-only expression: non-empty and free of `x` / `T`. */
export function validateTOnlyExpression(expression: string): string | undefined {
    const trimmed = expression.trim();
    if (trimmed.length === 0) {
        return 'Enter a time-only expression (for example `1e20` or `1e20 if t < 100 else 0`).';
    }
    if (/\b[xT]\b/.test(trimmed) || /\b[X]\b/.test(trimmed) || trimmed.includes('x[')) {
        return 'Time-dependent values must be functions of `t` only; `x` and `T` are not allowed here. Spatial functions need `ufl` operators and stay outside the 1D permeation editor.';
    }
    return undefined;
}

/** Validate a JSON object for the PETSc options passthrough. */
export function validatePetscOptionsJson(text: string): string | undefined {
    const trimmed = text.trim();
    if (trimmed.length === 0) {
        return 'Enter a JSON object such as `{ "snes_type": "newtonls" }`, or leave the field empty for curated defaults.';
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(trimmed);
    } catch {
        return 'Not valid JSON. Enter a JSON object with string, number, or boolean values.';
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return 'PETSc options must be a JSON object, not an array or scalar.';
    }
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
            return `Option \`${key}\` must be a string, number, or boolean.`;
        }
        if (['snes_atol', 'snes_rtol', 'snes_max_it'].includes(key)) {
            return `Option \`${key}\` is always taken from Settings; remove it from PETSc options.`;
        }
    }
    return undefined;
}

/** Parse PETSc options JSON into an object (empty text means no overrides). */
export function parsePetscOptionsJson(text: string): Record<string, string | number | boolean> {
    const trimmed = text.trim();
    if (trimmed.length === 0) {
        return {};
    }
    return JSON.parse(trimmed) as Record<string, string | number | boolean>;
}

/** Format PETSc options for the textarea (empty object renders as empty). */
export function formatPetscOptions(options: Record<string, string | number | boolean>): string {
    if (options === undefined || options === null || Object.keys(options).length === 0) {
        return '';
    }
    return JSON.stringify(options, null, 2);
}

// ============================================================================
// Mesh helpers
// ============================================================================

/**
 * Ensure the state holds a mesh entry (creates a 1D default when absent).
 *
 * Mutation is deliberate: callers pass a state copy from {@link commit} and
 * then edit the returned entry. Render paths must use
 * {@link displayMeshEntry} instead so opening the Mesh tab never changes the
 * case.
 */
export function ensureMeshEntry(state: FestimState): FestimMesh {
    if (state.mesh.length === 0) {
        state.mesh.push({ id: nextId(state.mesh), kind: 'mesh1d', coordinateSystem: 'cartesian', vertices: [0, 0.001] });
    }
    return state.mesh[0];
}

/** Read-only mesh entry for render paths; never mutates the state. */
export function displayMeshEntry(state: FestimState): FestimMesh {
    return (
        state.mesh[0] ?? {
            id: nextId(state.mesh),
            kind: 'mesh1d',
            coordinateSystem: 'cartesian',
            vertices: [0, 0.001]
        }
    );
}

/** Read the 1D vertices of the first mesh (empty when absent). */
export function readMeshVertices(state: FestimState): number[] {
    return state.mesh[0]?.vertices ?? [];
}

/** Validate 1D vertices: at least two, strictly increasing, finite. */
export function validateMeshVertices(vertices: readonly number[]): string | undefined {
    if (vertices.length < 2) {
        return 'A 1D mesh needs at least two vertices.';
    }
    for (const vertex of vertices) {
        if (typeof vertex !== 'number' || !Number.isFinite(vertex)) {
            return 'Every vertex must be a finite number (metres).';
        }
    }
    for (let index = 1; index < vertices.length; index += 1) {
        if (!(vertices[index] > vertices[index - 1])) {
            return 'Vertices must be sorted strictly ascending with no duplicates.';
        }
    }
    return undefined;
}

/** Generate uniformly spaced vertices between min and max (inclusive). */
export function generateUniformVertices(min: number, max: number, count: number): number[] {
    const n = Math.max(2, Math.min(2000, Math.floor(count) || 2));
    const vertices: number[] = [];
    for (let index = 0; index < n; index += 1) {
        vertices.push(min + ((max - min) * index) / (n - 1));
    }
    return vertices;
}

/**
 * Generate linearly graded vertices: spacing grows linearly from min to max,
 * so the mesh refines toward `min` (quadratic mapping, then re-sorted).
 */
export function generateLinearVertices(min: number, max: number, count: number): number[] {
    const n = Math.max(2, Math.min(2000, Math.floor(count) || 2));
    const vertices: number[] = [];
    for (let index = 0; index < n; index += 1) {
        const fraction = index / (n - 1);
        vertices.push(min + (max - min) * fraction * fraction);
    }
    return vertices;
}

/** Coordinate-system hint for the 1D permeation mesh. */
export function coordinateSystemHint(coordinateSystem: 'cartesian' | 'cylindrical' | 'spherical' | undefined): string {
    if (coordinateSystem === 'spherical') {
        return 'Spherical is 1D-only. Derived exports integrate with the spherical weight (r^2); a profile exporter returns the local value.';
    }
    if (coordinateSystem === 'cylindrical') {
        return 'Cylindrical is 1D/2D-only. Derived exports integrate with the cylindrical weight (r); a profile exporter returns the local value.';
    }
    return 'Cartesian has unit integration weight: volume exports are plain integrals over the 1D domain.';
}

/** Validate the coordinate system against the 1D mesh. */
export function validateCoordinateSystem(coordinateSystem: string | undefined): string | undefined {
    if (coordinateSystem === 'cartesian' || coordinateSystem === 'cylindrical' || coordinateSystem === 'spherical') {
        return undefined;
    }
    return 'Pick a coordinate system for the 1D mesh.';
}

// ============================================================================
// Small numeric / CSV helpers
// ============================================================================

/** Parse a number input (returns `NaN` when empty/invalid). */
export function parseNumberInput(text: string): number {
    const trimmed = text.trim();
    return trimmed.length === 0 ? Number.NaN : Number(trimmed);
}

/** Display a number input value (`''` for `NaN`). */
export function numberInputValue(value: number | undefined): string {
    return value === undefined || Number.isNaN(value) ? '' : String(value);
}

/**
 * Format a mesh vertex for display: plain decimal down to `1e-4`
 * (`0.00015` stays `0.00015`), scientific notation below that and at
 * `1e6` and above (`1.5e-7`, `2.5e+21`). Rounds plain decimals to ten
 * significant digits so computed vertices do not show float residue.
 */
export function formatVertexValue(value: number): string {
    if (!Number.isFinite(value)) {
        return String(value);
    }
    if (value === 0) {
        return '0';
    }
    const magnitude = Math.abs(value);
    if (magnitude >= 1e-4 && magnitude < 1e6) {
        return String(parseFloat(value.toPrecision(10)));
    }
    const match = /^([+-]?[\d.]+)e([+-]?\d+)$/.exec(value.toExponential(5));
    if (!match) {
        return String(value);
    }
    const mantissa = match[1].replace(/0+$/, '').replace(/\.$/, '');
    return `${mantissa === '' || mantissa === '-' ? '0' : mantissa}e${match[2]}`;
}

/** Material summary for a pick (name plus solubility law). */
export function materialLabel(material: FestimMaterial): string {
    return `${material.name} (${material.solubilityLaw ?? 'law unset'})`;
}

/** One CSV time/value row. */
export interface CsvRow {
    t: number;
    value: number;
}

/** Read the value-column label from a CSV header, or undefined for numeric/headerless data. */
export function readCsvValueLabel(text: string): string | undefined {
    const header = text.split(/\r?\n/).find((line) => line.trim().length > 0);
    if (header === undefined) {
        return undefined;
    }
    const parts = header.split(/[,\t;]+/).map((part) => part.trim());
    if (parts.length < 2 || parts[1].length === 0) {
        return undefined;
    }
    return /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i.test(parts[1]) ? undefined : parts[1];
}

/** Parse a derived-quantity CSV (`t(s),value` with a header row). */
export function parseDerivedCsv(text: string, maxRows = 500): CsvRow[] {
    const rows: CsvRow[] = [];
    const lines = text.split(/\r?\n/);
    for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed.length === 0 || trimmed.toLowerCase().startsWith('t(')) {
            continue;
        }
        const parts = trimmed.split(/[,\s;]+/).filter((part) => part.length > 0);
        if (parts.length < 2) {
            continue;
        }
        const t = Number(parts[0]);
        const value = Number(parts[1]);
        if (!Number.isFinite(t) || !Number.isFinite(value)) {
            continue;
        }
        rows.push({ t, value });
        if (rows.length >= maxRows) {
            break;
        }
    }
    return rows;
}

/** Parse a profile export (`x,c` rows, header optional). */
export function parseProfileCsv(text: string, maxRows = 500): CsvRow[] {
    return parseDerivedCsv(text, maxRows);
}

/** Whether a filename claims an inventory CSV. */
export function isCsvFileName(filename: string): boolean {
    return filename.toLowerCase().endsWith('.csv');
}

/** Whether a filename claims a field file (`.vtkhdf` / `.vtx` / `.xdmf`). */
export function isFieldFileName(filename: string): boolean {
    const lower = filename.toLowerCase();
    return lower.endsWith('.vtkhdf') || lower.endsWith('.vtx') || lower.endsWith('.xdmf');
}

// ============================================================================
// Full-physics integration helpers (codegen surface)
// ============================================================================

/** Extended value descriptor: constant, time-only, generic callable, or gas species. */
export type FestimValueDescriptorExt =
    | number
    | { kind: 'tCallable'; expr: string }
    | { kind: 'callable'; expr: string; args?: Array<'x' | 't' | 'T'> }
    | { kind: 'spatial'; expr: string }
    | { kind: 'conditional'; expr: string };

/** Material integration alias (library/citation traceability and dict maps are native fields). */
export type FestimMaterialExt = FestimMaterial;

/** Reaction integration alias (all four reaction classes, `arg_to_species`). */
export type FestimReactionExt = FestimReaction;

/** Source/IC integration alias (implantation descriptor, species-dependent values). */
export type FestimSourceExt = FestimSource;

/** Initial-condition integration alias. */
export type FestimInitialConditionExt = FestimInitialCondition;

/** Boundary-condition integration alias (Henry/Sievert/surface-reaction fields are native). */
export type FestimBoundaryConditionExt = FestimBoundaryCondition;

/** Temperature integration alias (analytic presets are native kinds). */
export type FestimTemperatureExt = FestimTemperatureDefinition;

/** Heat-problem integration alias (standalone heat solve). */
export type FestimHeatProblemExt = FestimHeatProblem;

/** Export integration alias (derived suite, custom quantities, reaction rates). */
export type FestimExportExt = FestimExport;

/** Implicit-species integration alias (separate collection, never in `model.species`). */
export type FestimImplicitSpeciesExt = FestimImplicitSpecies;

/** Trap integration alias (McNabb-Foster convenience, one per volume). */
export type FestimTrapExt = FestimTrap;

export function asMaterial(entry: FestimMaterial): FestimMaterialExt {
    return entry as FestimMaterialExt;
}

export function asReactionExt(entry: FestimReaction): FestimReactionExt {
    return entry;
}

export function asSourceExt(entry: FestimSource): FestimSourceExt {
    return entry;
}

export function asInitialConditionExt(entry: FestimInitialCondition): FestimInitialConditionExt {
    return entry;
}

export function asBoundaryConditionExt(entry: FestimBoundaryCondition): FestimBoundaryConditionExt {
    return entry;
}

export function asTemperatureExt(entry: FestimTemperatureDefinition): FestimTemperatureExt {
    return entry;
}

export function asHeatProblemExt(entry: FestimHeatProblem): FestimHeatProblemExt {
    return entry;
}

export function asExportExt(entry: FestimExport): FestimExportExt {
    return entry;
}

/** Read the constant magnitude of a number-or-callable value (`undefined` when callable). */
export function asNumberValue(value: number | FestimCallableValue | undefined): number | undefined {
    return typeof value === 'number' ? value : undefined;
}

/** Value-descriptor kind of a number-or-callable value. */
export function valueKindOf(value: FestimBCValue | FestimPressureValue | undefined): 'constant' | 'tCallable' | 'callable' | 'gasSpecies' {
    if (value === undefined || typeof value === 'number') {
        return 'constant';
    }
    if (value.kind === 'tCallable') {
        return 'tCallable';
    }
    if (value.kind === 'gasSpecies') {
        return 'gasSpecies';
    }
    return 'callable';
}

/** Display kind for the value editor (`callable` maps to the spatial pick). */
export function editorKindOf(value: FestimBCValue | FestimPressureValue | undefined): 'constant' | 't-only' | 'callable' | 'gasSpecies' {
    const kind = valueKindOf(value);
    if (kind === 'callable') {
        return 'callable';
    }
    if (kind === 'tCallable') {
        return 't-only';
    }
    return kind;
}

/** Expression body of a callable value (`''` when constant or gas species). */
export function callableExpressionOf(value: FestimBCValue | FestimPressureValue | undefined): string {
    if (value === undefined || typeof value === 'number' || value.kind === 'gasSpecies') {
        return '';
    }
    return value.expr;
}

/** Immutable-species and trap collection accessors (preserved when absent). */
export function implicitSpeciesOf(state: FestimState): FestimImplicitSpecies[] {
    return state.implicitSpecies ?? [];
}

export function trapsOf(state: FestimState): FestimTrap[] {
    return state.traps ?? [];
}

/** Tritium half-life preset (s, ~12.3 years). */
export const TRITIUM_HALF_LIFE_SECONDS = 3.888e8;

/** Enclosure-coupled pressure guidance (weak enforcement plus a penalty; the pressure is a live global DOF). */
export const GAS_SPECIES_REFUSED_HINT =
    'GasSpecies pressures are live enclosure pressures (one global DOF). Couple them weakly with a penalty; space/time-dependent enclosed values stay refused. Key: enforceWeakly + penalty.';

/** Curated fusion material library (data lives in `common/fusion-library.ts`). */
export { FUSION_LIBRARY, type FusionLibraryEntry } from '../../../../common/fusion-library';

/** Derived export classes (volume + surface + custom + reaction rate). */
export const DERIVED_EXPORT_KINDS = [
    'TotalVolume',
    'AverageVolume',
    'MaximumVolume',
    'MinimumVolume',
    'TotalSurface',
    'AverageSurface',
    'MaximumSurface',
    'MinimumSurface',
    'SurfaceFlux',
    'CustomQuantity'
] as const;

/** Field export classes (checkpoint is a restart input, never a viz format). */
export const FIELD_EXPORT_KINDS = ['SpeciesExport', 'TemperatureExport', 'CustomFieldExport', 'ReactionRateExport', 'Profile1D'] as const;

/** Field file formats. */
export const FIELD_FORMATS = ['vtx', 'vtkhdf', 'xdmf', 'checkpoint'] as const;

/** Whether an export kind is a derived-quantity series. */
export function isDerivedExportKind(kind: string): boolean {
    return (DERIVED_EXPORT_KINDS as readonly string[]).includes(kind);
}

/** Validate a derived-quantity filename (must end `.csv`/`.txt`). */
export function validateDerivedFilename(filename: string): string | undefined {
    const lower = filename.trim().toLowerCase();
    if (lower.length === 0) {
        return 'Enter a filename ending in .csv or .txt.';
    }
    if (!lower.endsWith('.csv') && !lower.endsWith('.txt')) {
        return 'Derived exports write CSV/TXT series; the filename must end in .csv or .txt.';
    }
    return undefined;
}

/** Parsed field-export times plus inline error/near-duplicate warnings. */
export interface ParsedExportTimes {
    /** Sorted, unique, finite, positive times (empty means every step). */
    times: number[];
    /** Inline error; when set the input must not be committed. */
    error?: string;
    /** Near-duplicate warnings from FESTIM's export-time matcher. */
    warnings: string[];
}

/** Parse the comma-separated Times (s) field into sorted, unique, positive times. */
export function parseExportTimesInput(text: string, atol = 0, rtol = 1e-5): ParsedExportTimes {
    const tokens = text
        .split(/[,\s;]+/)
        .map((token) => token.trim())
        .filter((token) => token.length > 0);
    if (tokens.length === 0) {
        return { times: [], warnings: [] };
    }
    const values: number[] = [];
    for (const token of tokens) {
        const parsed = parseNumberInput(token);
        if (!Number.isFinite(parsed) || parsed <= 0) {
            return {
                times: [],
                error: 'Times must be finite positive numbers in seconds (comma-separated); leave empty to export every step.',
                warnings: []
            };
        }
        values.push(parsed);
    }
    const times = normalizeFestimExportTimes(values);
    const warnings = nearDuplicateFestimExportTimes(times, atol, rtol).map(
        ([first, second]) => `Times ${first} and ${second} are within the export-time tolerance; FESTIM matches them to the same step.`
    );
    return { times, warnings };
}

/** Format persisted export times for the comma-separated input. */
export function formatExportTimesInput(times: number[] | undefined): string {
    return normalizeFestimExportTimes(times).join(', ');
}

/** Validate that paired Arrhenius maps share keys exactly. */
export function validatePairedDictKeys(
    left: number | Record<string, number> | undefined,
    right: number | Record<string, number> | undefined
): string | undefined {
    const leftIsMap = typeof left === 'object' && left !== null;
    const rightIsMap = typeof right === 'object' && right !== null;
    if (leftIsMap !== rightIsMap) {
        return 'Paired Arrhenius maps must both be single numbers or both be per-species maps; mixing a float with a dict is rejected.';
    }
    if (leftIsMap && rightIsMap) {
        const leftKeys = Object.keys(left as Record<string, number>)
            .sort()
            .join(',');
        const rightKeys = Object.keys(right as Record<string, number>)
            .sort()
            .join(',');
        if (leftKeys !== rightKeys) {
            return 'Paired Arrhenius maps must share keys exactly (same species in D_0 and E_D, in K_S_0 and E_K_S).';
        }
    }
    return undefined;
}

/** Validate `arg_to_species` mappings: no double-mapping, no unused keys. */
export function validateArgToSpecies(
    mapping: Record<string, number> | undefined,
    speciesIds: ReadonlySet<number>
): Array<{ severity: 'error' | 'warning'; message: string }> {
    const findings: Array<{ severity: 'error' | 'warning'; message: string }> = [];
    if (mapping === undefined) {
        return findings;
    }
    const keys = Object.keys(mapping);
    if (new Set(keys).size < keys.length) {
        findings.push({ severity: 'error', message: 'An arg_to_species key is mapped twice (double mapping).' });
    }
    for (const [key, speciesId] of Object.entries(mapping)) {
        if (!speciesIds.has(speciesId)) {
            findings.push({ severity: 'warning', message: `arg_to_species key '${key}' points at an unknown species.` });
        }
    }
    if (keys.length === 0) {
        findings.push({ severity: 'warning', message: 'arg_to_species is empty; the expression cannot use species values.' });
    }
    return findings;
}

/** Validate an Arrhenius reaction backward-rate rule. */
export function validateArrheniusBackward(reaction: FestimReactionExt): string | undefined {
    const hasProduct = Array.isArray(reaction.productIds) && reaction.productIds.length > 0;
    const hasBackward = reaction.p0 !== undefined || reaction.eP !== undefined;
    if (!hasProduct && hasBackward) {
        return 'p_0/E_p require a product species; without a product the backward rate is forbidden.';
    }
    if (hasProduct && reaction.p0 === undefined) {
        return 'With a product species, p_0/E_p are required (the backward rate must be set).';
    }
    return undefined;
}

/** Whether an expression references the temperature (heat sources reject it). */
export function expressionReferencesTemperature(expression: string): boolean {
    return /\bT\b/.test(expression);
}

// ============================================================================
// Enclosures, interfaces and manifolds (discontinuous problem family)
// ============================================================================

/** Gas-species names flattened across every enclosure in the state. */
export function gasSpeciesNamesOf(state: FestimState): string[] {
    return (state.enclosures ?? []).flatMap((enclosure) => (asEnclosureExt(enclosure).species ?? []).map((entry) => entry.name));
}

/** Active problem family (continuous unless the state selects the discontinuous family). */
export function problemKindOf(state: FestimState): 'continuous' | 'discontinuous' {
    return state.problemKind === 'discontinuous' ? 'discontinuous' : 'continuous';
}

/** Volume ids defaulted into every species restriction, sorted ascending. */
export function speciesSubdomainDefaults(state: FestimState): number[] {
    return volumeSubdomainIds(state);
}

/**
 * Apply a problem-family switch to a state copy. Switching to discontinuous
 * fills every empty species/implicit-species restriction with all volume ids;
 * authored restrictions are preserved and no continuous-only content is
 * deleted. Switching back to continuous keeps the data for validation.
 */
export function applyProblemFamily(next: FestimState, kind: 'continuous' | 'discontinuous'): void {
    next.problemKind = kind;
    if (kind !== 'discontinuous') {
        return;
    }
    const defaults = speciesSubdomainDefaults(next);
    if (defaults.length === 0) {
        return;
    }
    for (const species of next.species ?? []) {
        if (!Array.isArray(species.subdomains) || species.subdomains.length === 0) {
            species.subdomains = [...defaults];
        }
    }
    for (const entry of next.implicitSpecies ?? []) {
        if (!Array.isArray(entry.subdomains) || entry.subdomains.length === 0) {
            entry.subdomains = [...defaults];
        }
    }
}

/**
 * Next id free in the facet namespace (surface subdomains, manifold volumes,
 * and interfaces share it in the discontinuous solver).
 */
export function nextFacetId(state: FestimState): number {
    const ids: number[] = [];
    for (const entry of state.subdomains ?? []) {
        if ((entry.kind === 'surface' || entry.dim !== undefined) && Number.isInteger(entry.id)) {
            ids.push(entry.id);
        }
    }
    for (const entry of state.interfaces ?? []) {
        if (Number.isInteger(entry.id)) {
            ids.push(entry.id);
        }
    }
    return nextId(ids.map((id) => ({ id })));
}

/** Get the subdomains whose entries set `dim` (codimensional manifolds). */
export function manifoldsOf(state: FestimState): FestimSubdomain[] {
    return (state.subdomains ?? []).filter((entry) => entry.dim !== undefined);
}

/** Whether a subdomain entry is a manifold volume (codim-1) or manifold boundary (codim-2). */
export function isManifoldSubdomain(entry: FestimSubdomain): boolean {
    return entry.dim !== undefined;
}

/** Topological mesh dimension implied by the state (the XDMF default assumes a 3-D mesh). */
export function meshDimensionOf(state: FestimState): number {
    const mesh = state.mesh?.[0];
    if (mesh?.meshDimension !== undefined && Number.isInteger(mesh.meshDimension) && mesh.meshDimension >= 1 && mesh.meshDimension <= 3) {
        return mesh.meshDimension;
    }
    return mesh?.kind === 'mesh1d' ? 1 : 3;
}

/** Codimension expectations for the mesh dimension in the state. `codim2` is `undefined` on 1-D meshes. */
export function manifoldDimsOf(state: FestimState): { meshDim: number; codim1: number; codim2?: number } {
    const meshDim = meshDimensionOf(state);
    return { meshDim, codim1: meshDim - 1, codim2: meshDim - 2 >= 0 ? meshDim - 2 : undefined };
}

/** Gas constant values (SI): `k_B_SI` for atoms/m^3, `R` for mol/m^3 numbers. */
export const GAS_CONSTANT_K_B_SI = 1.38e-23;
export const GAS_CONSTANT_R = 8.314;

/** DOLFINx version probe banner shown above the enclosure editors. */
export const ENCLOSURE_DOLFINX_HINT =
    'Enclosures need dolfinx >= 0.11 (real function spaces); the run probes dolfinx.__version__ at runtime and refuses below that.';

/** Steady-state pressure guard: a lone `PrescribedFlowRate` leaves the pressure undetermined. */
export const STEADY_DETERMINED_HINT =
    'Steady state with a lone PrescribedFlowRate leaves the pressure undetermined (ValueError); add a Pump or Reservoir opening.';

/** Weak-coupling hint: a live gas pressure is a real-space unknown and cannot be interpolated. */
export const WEAK_GAS_COUPLING_HINT =
    'Live GasSpecies pressures are single global DOFs in a real function space and cannot be interpolated: enforce weakly with a penalty.';

/** Space/time-dependent enclosed values are refused for a live gas pressure. */
export const ENCLOSED_VALUE_REFUSED_HINT =
    'Space/time-dependent enclosed values are refused: a GasSpecies pressure depends only on the enclosure temperature and total inflow, so x/T callable pressures cannot represent it.';

/** Surface-list area-measurability rule (the plain list form carries an implicit area of 1.0). */
export const SURFACE_AREA_MEASURABILITY_HINT =
    'The plain surface list (area 1.0 each) is only valid where the mesh measures area fully: 3D Cartesian, 2D cylindrical, or 1D spherical. Other coordinates need the dict form with explicit areas.';

/** Enclosure-connection mirror note. */
export const ENCLOSURE_CONNECTION_MIRROR_HINT =
    'EnclosureConnection is declared once and mirrored at link time; each side uses its own enclosure thermal energy.';

/** Interface detailed-balance pre-flight note. */
export const DETAILED_BALANCE_HINT =
    'Detailed balance ties k_plus/k_minus to the two solubilities (Sievert/Henry ratio); an unphysical ratio never reaches equilibrium.';

/** Manifold tangential-transport note. */
export const MANIFOLD_TRANSPORT_HINT =
    'Manifold transport is tangential: the normal component of drift is ignored on the manifold submesh.';

/** Manifold placement guard note. */
export const MANIFOLD_PLACEMENT_HINT = 'A manifold must be wholly interior or wholly exterior; mixed placement is refused at initialise.';

/** Missing codim-2 boundary note (`ft=None`): natural zero-flux, Dirichlet refused. */
export const MANIFOLD_NO_BOUNDARY_HINT =
    'Without a codim-2 boundary subdomain (ft=None) a manifold gets natural zero-flux; FixedConcentrationBC on it is refused.';

/** Manifold/interface facet-overlap note. */
export const MANIFOLD_INTERFACE_OVERLAP_HINT =
    'A manifold cannot overlap an interface on the same facets; check the ids shared with the Interfaces tab.';

/** Manifold integral-only export note. */
export const MANIFOLD_EXPORT_HINT =
    'Inside the discontinuous problem only integral exports run on manifolds; surface fluxes reading the bulk side from a manifold facet are refused.';

/** Units conversion helper for bulk↔manifold exchange: volumetric source (particles/m^3/s) from a flux `J` divided by `lambda`. */
export function manifoldExchangeSource(flux: number, lambda: number): number {
    if (!Number.isFinite(flux) || !Number.isFinite(lambda) || lambda <= 0) {
        return Number.NaN;
    }
    return flux / lambda;
}

/** Enclosure/opening integration shapes are schema-owned; these aliases keep
 * the UI pointed at the canonical types (`FestimGasSpecies`, `FestimOpening`,
 * `FestimEnclosure`). The `mode`/`kPlus`/`kMinus` extension fields on
 * interfaces have no schema owner yet and survive JSON state copies; `FestimInterface` stays the codegen contract entry. */
export type FestimGasSpeciesExt = FestimGasSpecies;
export type FestimEnclosureOpeningExt = FestimOpening;
export type FestimEnclosureOpeningKind = FestimOpening['kind'];

/** Enclosure integration shape: the schema entry plus the UI-only surface-form pick. */
export interface FestimEnclosureExt extends FestimEnclosure {
    /** Surface form the editor shows: `list` (`surfaceIds`, implicit area 1.0) vs `dict` (`surfaces`, explicit areas). */
    surfacesForm?: 'list' | 'dict';
}

/** Interface mode: LTE coupling (`Interface`) or mass-action kinetics (`InterfaceReaction`). */
export type FestimInterfaceMode = 'lte' | 'reaction';

/** Interface integration shape (the open schema is the codegen contract; these fields survive JSON state copies). */
export interface FestimInterfaceExt {
    /** Unique interface id (facet-unique). */
    id: number;
    /** Human-readable name. */
    name?: string;
    /** Coupled subdomain ids (exactly two). */
    subdomains?: number[];
    /** Coupling method (LTE only). */
    method?: 'penalty' | 'nitsche';
    /** Penalty term (LTE only, default 10.0 upstream). */
    penaltyTerm?: number;
    /** Coupling mode. */
    mode?: FestimInterfaceMode;
    /** Reactant species ids (reaction mode, first-subdomain side). */
    reactantIds?: number[];
    /** Product species ids (reaction mode, second-subdomain side). */
    productIds?: number[];
    /** Forward rate constant `k_plus`. */
    kPlus?: number;
    /** Backward rate constant `k_minus`. */
    kMinus?: number;
}

export function asEnclosureExt(entry: FestimEnclosure): FestimEnclosureExt {
    return entry as unknown as FestimEnclosureExt;
}

export function asInterfaceExt(entry: FestimInterface): FestimInterfaceExt {
    return entry as unknown as FestimInterfaceExt;
}

/** Enclosure integration accessors (unknown sections survive as empty arrays). */
export function enclosuresOf(state: FestimState): FestimEnclosureExt[] {
    return (state.enclosures ?? []).map((entry) => asEnclosureExt(entry));
}

export function interfacesOf(state: FestimState): FestimInterfaceExt[] {
    return (state.interfaces ?? []).map((entry) => asInterfaceExt(entry));
}

/** Whether the opening list is a lone `PrescribedFlowRate`. */
export function isLonePrescribedFlow(openings: FestimEnclosureOpeningExt[] | undefined): boolean {
    return Array.isArray(openings) && openings.length === 1 && openings[0].kind === 'prescribed-flow-rate';
}

/** Steady-state pressure finding (a lone `PrescribedFlowRate` does not determine the pressure). */
export function steadyDeterminedFinding(enclosure: FestimEnclosureExt, transient: boolean): string | undefined {
    if (transient === true) {
        return undefined;
    }
    if (!isLonePrescribedFlow(enclosure.openings)) {
        return undefined;
    }
    return `${STEADY_DETERMINED_HINT} Enclosure ${enclosure.id} has a lone PrescribedFlowRate.`;
}

/** Whether the plain surface-list form measures area fully for a mesh coordinate system/dimension. */
export function isAreaMeasurableListForm(coordinateSystem: string | undefined, meshDim: number | undefined): boolean {
    if (coordinateSystem === 'cartesian' && meshDim === 3) {
        return true;
    }
    if (coordinateSystem === 'cylindrical' && meshDim === 2) {
        return true;
    }
    if (coordinateSystem === 'spherical' && meshDim === 1) {
        return true;
    }
    return false;
}

/** Area-form finding for an enclosure surface list. */
export function surfaceAreaFinding(enclosure: FestimEnclosureExt, state: FestimState): string | undefined {
    const form = enclosure.surfacesForm ?? 'dict';
    if (form === 'dict') {
        const missing = (enclosure.surfaces ?? []).some(
            (entry) => entry.area === undefined || !Number.isFinite(entry.area) || entry.area <= 0
        );
        return missing ? 'The dict surface form needs a positive explicit area on every surface.' : undefined;
    }
    const mesh = state.mesh?.[0];
    return isAreaMeasurableListForm(mesh?.coordinateSystem, meshDimensionOf(state)) ? undefined : SURFACE_AREA_MEASURABILITY_HINT;
}

/** Validate an enclosure (volume, species, temperature, connection species). */
export function validateEnclosure(enclosure: FestimEnclosureExt): string | undefined {
    if (enclosure.volume === undefined || !Number.isFinite(enclosure.volume) || enclosure.volume <= 0) {
        return 'Enclosure volume must be a positive number of cubic metres.';
    }
    const species = enclosure.species ?? [];
    if (species.length === 0) {
        return 'An enclosure needs at least one gas species.';
    }
    if (species.some((entry) => entry.name.trim().length === 0)) {
        return 'Every gas species needs a name.';
    }
    for (const opening of enclosure.openings ?? []) {
        if (opening.kind === 'enclosure-connection') {
            const ids = opening.speciesIds ?? [];
            if (ids.length !== 2) {
                return 'EnclosureConnection needs exactly two gas species (one per enclosure).';
            }
        }
    }
    return undefined;
}

/** Validate an enclosure-coupled pressure dispatch (weak enforcement plus a penalty). */
export function validateEnclosureCoupledBc(
    pressure: FestimPressureValue | undefined,
    enforceWeakly: boolean | undefined,
    penalty: number | undefined
): string | undefined {
    if (pressure === undefined || typeof pressure === 'number') {
        return undefined;
    }
    if (pressure.kind !== 'gasSpecies') {
        return undefined;
    }
    if (enforceWeakly !== true || penalty === undefined || !Number.isFinite(penalty) || penalty <= 0) {
        return 'Enclosure-coupled boundary conditions must enforce weakly with a penalty (~10-100); the live gas pressure cannot be interpolated.';
    }
    return undefined;
}

/** Equilibrium ratio `k_plus/k_minus` (undefined until both rates are set). */
export function interfaceDetailedBalanceRatio(entry: FestimInterfaceExt): number | undefined {
    if (entry.kPlus === undefined || entry.kMinus === undefined || entry.kMinus === 0) {
        return undefined;
    }
    return entry.kPlus / entry.kMinus;
}

/** Drift and 2D/3D ingestion helpers shared by the Drift and Mesh tabs. */

// ============================================================================
// Drift helpers
// ============================================================================

/** Drift term integration alias (all four kinds, divergence form). */
export type FestimDriftTermExt = FestimDriftTerm;

/** Drift class choices for the builder dialog. */
export type FestimDriftKind = FestimDriftTerm['kind'];

/** Human-readable class name for a drift term. */
export function driftClassName(kind: FestimDriftTermExt['kind']): string {
    if (kind === 'soret') {
        return 'SoretTerm';
    }
    if (kind === 'electromigration') {
        return 'ElectromigrationTerm';
    }
    if (kind === 'stress') {
        return 'StressDriftTerm';
    }
    return 'AdvectionTerm';
}

/**
 * Divergence-form note over every drift card: drift assembles as
 * `J = -D ∇c + c v` (weak form `-∫c v·∇w`); flux BCs constrain the total
 * flux, untagged boundaries are no-flux, and outlets carry the species out
 * with an `OutflowBC`.
 */
export const DIVERGENCE_FORM_HINT =
    'Drift assembles in divergence form `∇·(c v)` (`J = -D ∇c + c v`). Flux BCs constrain the total flux, untagged boundaries are no-flux, and outlets need an `OutflowBC`.';

/** Outflow outlet hint shown through the drift editors. */
export const OUTFLOW_OUTLET_HINT =
    'Put an `OutflowBC` on the outlet surface the drift carries the species through; it cancels the divergence-form boundary term.';

/** Stress-assisted drift note: FESTIM does not solve mechanics, so the field is supplied. */
export const STRESS_DRIFT_HINT =
    'FESTIM does not solve mechanics: supply the hydrostatic stress `σ_h = tr(σ)/3` from a separate solve on the same mesh (for example a `dolfinx.fem.Function`) or give it as a constant or `x`/`t`/`T` callable. The project schema stores the constant/callable form only; assign a `fem.Function` in the generated script before `initialise()` if you need a computed field.';

/** Cell Peclet number for the advection refinement advisory. */
export function cellPeclet(
    velocityMagnitude: number | undefined,
    meshSpacing: number | undefined,
    diffusion: number | undefined
): number | undefined {
    if (
        velocityMagnitude === undefined ||
        meshSpacing === undefined ||
        diffusion === undefined ||
        !Number.isFinite(velocityMagnitude) ||
        !Number.isFinite(meshSpacing) ||
        !Number.isFinite(diffusion) ||
        diffusion <= 0
    ) {
        return undefined;
    }
    return (velocityMagnitude * meshSpacing) / diffusion;
}

/**
 * Cell-Peclet advisory for one advection term. `undefined` means the inputs
 * are insufficient; the tab falls back to the refinement hint, never silent.
 */
export function pecletAdvisory(
    velocityMagnitude: number | undefined,
    meshSpacing: number | undefined,
    diffusion: number | undefined
): string | undefined {
    const pe = cellPeclet(velocityMagnitude, meshSpacing, diffusion);
    if (pe !== undefined) {
        return pe > 1
            ? `Cell Peclet Pe = |v|h/D is ${pe.toPrecision(2)} (> 1 oscillates with no stabilisation): refine the mesh where velocity is large.`
            : undefined;
    }
    return undefined;
}

/** Smallest positive 1D cell spacing across the authored vertices/blocks (`undefined` when unknowable). */
export function minMeshSpacing(state: FestimState): number | undefined {
    const mesh = state.mesh?.[0];
    if (mesh?.kind !== 'mesh1d') {
        return undefined;
    }
    const vertices: number[] | undefined = mesh.vertices ?? (Array.isArray(mesh.blocks) ? (mesh.blocks as number[][]).flat() : undefined);
    if (!Array.isArray(vertices) || vertices.length < 2) {
        return undefined;
    }
    const sorted = [...vertices].sort((a, b) => a - b);
    let minimum = Number.POSITIVE_INFINITY;
    for (let index = 1; index < sorted.length; index += 1) {
        const delta = sorted[index] - sorted[index - 1];
        if (delta > 0 && delta < minimum) {
            minimum = delta;
        }
    }
    return Number.isFinite(minimum) ? minimum : undefined;
}

/** Diffusion coefficient feeding the Pe advisory (the first material `D_0` when numeric). */
export function diffusionForPeclet(state: FestimState): number | undefined {
    const material = state.materials?.[0];
    return typeof material?.d0 === 'number' && Number.isFinite(material.d0) ? material.d0 : undefined;
}

/** All drift terms: the canonical `driftTerms` plus deprecated `advectionTerms` entries (kept, never dropped). */
export function driftTermsOf(state: FestimState): FestimDriftTermExt[] {
    const canonical = (state.driftTerms ?? []).map((entry) => entry as FestimDriftTermExt);
    const legacyRaw = (state as unknown as Record<string, unknown>)['advectionTerms'];
    const legacy = Array.isArray(legacyRaw) ? (legacyRaw as FestimDriftTermExt[]) : [];
    return [...canonical, ...legacy];
}

/** Whether the state still carries deprecated `advectionTerms` entries. */
export function hasDeprecatedAdvectionTerms(state: FestimState): boolean {
    const legacyRaw = (state as unknown as Record<string, unknown>)['advectionTerms'];
    return Array.isArray(legacyRaw) && (legacyRaw as FestimDriftTermExt[]).length > 0;
}

/** Deprecated alias note (accepted with a warning, canonical field is `driftTerms`). */
export const DEPRECATED_ADVECTION_TERMS_HINT =
    'Deprecated `advection_terms` entries are kept and merged into `driftTerms` at generation time (upstream warns); move them into `driftTerms` to silence the warning.';

/**
 * Validate an advection velocity field: uploaded `fem.Function`, exactly-`("t",)`
 * callable, or a static spatial expression with one component per ambient
 * dimension on a 2D/3D mesh.
 */
export function validateVelocityField(
    velocity: FestimVelocityField | FestimCallableValue | undefined,
    meshDimension?: number
): string | undefined {
    if (velocity === undefined) {
        return 'Advection terms need a velocity field: upload a `fem.Function` or give a callable of `t`.';
    }
    const record = velocity as unknown as Record<string, unknown>;
    const kind = record['kind'];
    if (kind === 'fem-function') {
        const filename = record['filename'];
        if (typeof filename !== 'string' || filename.trim().length === 0) {
            return 'Upload the `fem.Function` velocity field (project-relative path).';
        }
        return undefined;
    }
    if (kind === 'expression') {
        if (meshDimension === 1) {
            return 'Spatial velocity expressions need a 2D or 3D mesh; 1D advection is not supported.';
        }
        const args = record['args'];
        if (Array.isArray(args) && !(args.length === 1 && args[0] === 'x')) {
            return 'Spatial velocity components are expressions over `x` only.';
        }
        const components = record['components'];
        if (!Array.isArray(components)) {
            return 'Give one scalar spatial expression per mesh dimension (2 or 3).';
        }
        const expected = meshDimension !== undefined && meshDimension >= 2 ? meshDimension : undefined;
        if (expected !== undefined && components.length !== expected) {
            return `Give exactly ${expected} spatial velocity components, one per ambient dimension.`;
        }
        if (expected === undefined && components.length !== 2 && components.length !== 3) {
            return 'Give 2 or 3 spatial velocity components.';
        }
        if (components.some((component) => typeof component !== 'string' || component.trim().length === 0)) {
            return 'Write `0.0` for a zero spatial velocity component; empty expressions are refused.';
        }
        if (components.some((component) => typeof component === 'string' && /\bt\b/.test(component))) {
            return 'Spatial velocity expressions are static; remove `t` and use a callable of `t` for time dependence.';
        }
        return undefined;
    }
    if (kind === 'callable-t' || isCallableLikeDescriptor(velocity)) {
        const expr = record['expr'];
        if (typeof expr !== 'string' || expr.trim().length === 0) {
            return 'Provide a callable of `t` returning a `fem.Function`.';
        }
        const args = readCallableArgs(velocity);
        if (args !== undefined && !(args.length === 1 && args[0] === 't')) {
            return 'Velocity callables must be exactly `callable(t)`; x-bearing velocity callables are not allowed.';
        }
        return undefined;
    }
    if (typeof velocity !== 'object') {
        return 'Use an uploaded `fem.Function` velocity or a callable of `t`.';
    }
    return 'Use an uploaded `fem.Function` velocity or a callable of `t`.';
}

/** Whether a value is a callable descriptor (`callable`/`spatial`/`conditional` carrying an `expr`). */
function isCallableLikeDescriptor(value: unknown): boolean {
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

/** Whether a value is any authorable callable descriptor, including a time-only one. */
function isAnyCallableDescriptor(value: unknown): boolean {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return false;
    }
    const record = value as Record<string, unknown>;
    const expr = record['expr'];
    if (typeof expr !== 'string' || expr.trim().length === 0) {
        return false;
    }
    if (record['kind'] === 'tCallable') {
        return true;
    }
    return isCallableLikeDescriptor(value);
}

/** Callable arguments of a descriptor (`undefined` when not a callable). */
function readCallableArgs(value: unknown): string[] | undefined {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return undefined;
    }
    const record = value as Record<string, unknown>;
    if (Array.isArray(record['args'])) {
        return (record['args'] as unknown[]).filter((arg): arg is string => typeof arg === 'string');
    }
    if (record['kind'] === 'tCallable') {
        return ['t'];
    }
    return undefined;
}

/** Zero-velocity warning for a drift term (mirrors the solver warning). */
export function zeroVelocityWarning(term: FestimDriftTermExt): string | undefined {
    if (term.kind === 'soret' && typeof term.qStar === 'number' && term.qStar === 0) {
        return 'Zero drift velocity: `Q* = 0` means the Soret term vanishes.';
    }
    if (term.kind === 'electromigration' && typeof term.charge === 'number' && term.charge === 0) {
        return 'Zero drift velocity: `z = 0` means the electromigration term vanishes.';
    }
    if (term.kind === 'stress' && typeof term.partialMolarVolume === 'number' && term.partialMolarVolume === 0) {
        return 'Zero drift velocity: `V_H = 0` means the stress term vanishes.';
    }
    if (term.kind === 'advection' && term.velocityMagnitude === 0) {
        return 'Zero drift velocity: the advection magnitude is 0.';
    }
    return undefined;
}

/** Whether a hydrostatic-stress value has no spatial gradient (constant or t-only). */
function stressIsSpatiallyUniform(value: FestimDriftTermExt['hydrostaticStress']): boolean {
    if (typeof value === 'number') {
        return Number.isFinite(value);
    }
    if (value === undefined) {
        return false;
    }
    const record = value as unknown as Record<string, unknown>;
    if (record['kind'] === 'tCallable') {
        return true;
    }
    const args = readCallableArgs(value);
    if (args !== undefined) {
        return args.every((arg) => arg === 't');
    }
    return typeof record['expr'] === 'string' && !/\b[xT]\b/.test(record['expr']);
}

/**
 * Uniform-field warning: the Soret term vanishes for a uniform temperature,
 * the electromigration term vanishes for a uniform potential, and the stress
 * term vanishes for a uniform hydrostatic stress (zero gradient).
 */
export function uniformDriftWarning(term: FestimDriftTermExt, state: FestimState): string | undefined {
    if (term.kind === 'soret') {
        const temperature = state.temperature?.[0];
        if (temperature !== undefined && temperature.kind === 'constant') {
            return 'Soret terms vanish for a spatially uniform temperature; give `T` as a function of `x` (or couple a heat problem).';
        }
        return undefined;
    }
    if (term.kind === 'electromigration') {
        if (typeof term.potential === 'number' && Number.isFinite(term.potential)) {
            return 'Electromigration terms vanish for a spatially uniform potential; give the potential as a function of `x`.';
        }
        return undefined;
    }
    if (term.kind === 'stress') {
        if (stressIsSpatiallyUniform(term.hydrostaticStress)) {
            return 'Stress drift terms vanish for a spatially uniform stress (`σ_h` has no gradient); give `σ_h` as a function of `x`, or pass a mechanics stress field.';
        }
        return undefined;
    }
    return undefined;
}

/** Whether any boundary condition is an outflow (the drift outlet pattern). */
export function hasOutflowBoundaryCondition(state: FestimState): boolean {
    return (state.boundaryConditions ?? []).some((entry) => entry.kind === 'outflow');
}

/** Missing-outlet finding shown over the drift editors (a closed end without `OutflowBC`). */
export function missingOutflowFinding(state: FestimState): string | undefined {
    if (driftTermsOf(state).length === 0 || hasOutflowBoundaryCondition(state)) {
        return undefined;
    }
    return 'Drift terms act with no `OutflowBC`: an untagged outlet is a closed end. Add one in Boundary Conditions.';
}

/** Validate a drift entry structurally (mirrors the schema validator). */
export function validateDriftTerm(term: FestimDriftTermExt): string | undefined {
    if (term.kind !== 'soret' && term.kind !== 'electromigration' && term.kind !== 'advection' && term.kind !== 'stress') {
        return `Drift term ${term.id} uses kind '${term.kind}'; pick Soret, electromigration, advection, or stress.`;
    }
    if (term.kind === 'soret' && term.qStar === undefined) {
        return `Soret term ${term.id} is missing Q* (eV).`;
    }
    if (term.kind === 'electromigration') {
        if (term.charge === undefined) {
            return `Electromigration term ${term.id} is missing a charge z.`;
        }
        if (term.potential === undefined) {
            return `Electromigration term ${term.id} is missing a potential (V).`;
        }
    }
    if (term.kind === 'stress') {
        const vh = term.partialMolarVolume;
        if (vh === undefined) {
            return `Stress drift term ${term.id} is missing the partial molar volume V_H (m3/mol).`;
        }
        if (typeof vh === 'number' && !Number.isFinite(vh)) {
            return `Stress drift term ${term.id} has an invalid partial molar volume V_H.`;
        }
        if (typeof vh !== 'number' && !isAnyCallableDescriptor(vh)) {
            return `Stress drift term ${term.id} has an unsupported partial molar volume V_H.`;
        }
        const sigma = term.hydrostaticStress;
        if (sigma === undefined) {
            return `Stress drift term ${term.id} is missing the hydrostatic stress σ_h (Pa).`;
        }
        if (typeof sigma === 'number' && !Number.isFinite(sigma)) {
            return `Stress drift term ${term.id} has an invalid hydrostatic stress σ_h.`;
        }
        if (typeof sigma !== 'number' && !isAnyCallableDescriptor(sigma)) {
            return `Stress drift term ${term.id} has an unsupported hydrostatic stress σ_h.`;
        }
    }
    if (term.kind === 'advection') {
        return validateVelocityField(term.velocity as FestimVelocityField | FestimCallableValue | undefined);
    }
    return undefined;
}

// ============================================================================
// 2D/3D ingestion helpers
// ============================================================================

/** Mesh source kind supported by the Mesh tab editors. */
export type FestimMeshKind = 'mesh1d' | 'xdmf' | 'dolfinx';

/** Mesh-kind integration alias for the Mesh tab. */
export type FestimMeshKindExt = FestimMeshKind;

/** Mesh kind of the first mesh entry (`mesh1d` when absent). */
export function meshKindOf(state: FestimState): FestimMeshKind {
    const kind = state.mesh?.[0]?.kind;
    return kind === 'xdmf' || kind === 'dolfinx' ? kind : 'mesh1d';
}

/** Tag-name presets: meshio writers (`Grid` everywhere) vs `XDMFFile` writers (`mesh` / `mesh_tags`). */
export const XDMF_TAG_PRESETS = {
    grid: { meshName: 'Grid', volumeMeshtagsName: 'Grid', surfaceMeshtagsName: 'Grid' },
    dolfinx: { meshName: 'mesh', volumeMeshtagsName: 'mesh_tags', surfaceMeshtagsName: 'mesh_tags' }
} as const;

/** Read the XDMF tag names of a mesh entry (meshio `Grid` defaults). */
export function xdmfTagNames(mesh: FestimMesh): { meshName: string; volumeMeshtagsName: string; surfaceMeshtagsName: string } {
    return {
        meshName: mesh.meshName ?? 'Grid',
        volumeMeshtagsName: mesh.volumeMeshtagsName ?? 'Grid',
        surfaceMeshtagsName: mesh.surfaceMeshtagsName ?? 'Grid'
    };
}

/** XDMF ingestion structural finding (both files required). */
export function validateXdmfMesh(mesh: FestimMesh): string | undefined {
    if (typeof mesh.volumeFile !== 'string' || mesh.volumeFile.trim().length === 0) {
        return 'Pick the XDMF volume file written by the CAD mesher.';
    }
    if (typeof mesh.facetFile !== 'string' || mesh.facetFile.trim().length === 0) {
        return 'Pick the XDMF facet file carrying the facet tags.';
    }
    return undefined;
}

/** XDMF plumbing note (id == tag value; files carry the tags, no locators). */
export const XDMF_TAG_VALUE_NOTE =
    'Subdomain `id` values must equal the meshtag values in the files; the mesh reads from the volume file only and facet tags come from the facet file. Locators are not needed.';

/** No-locator note for DOLFINx meshes (fallback claims all only for a single bare subdomain). */
export const DOLFINX_NO_LOCATOR_NOTE =
    'Without a locator, a single volume/surface subdomain claims every cell / exterior facet; with several subdomains a coordinate predicate is mandatory.';

/** Locator predicate kinds offered by the Mesh tab (`x-le`/`x-ge`/`x-eq`/`x-between`/`isclose`/`custom`). */
export const LOCATOR_KINDS = ['x-le', 'x-ge', 'x-eq', 'x-between', 'isclose', 'custom'] as const;

/** Validate one locator predicate (mirrors the schema validator). */
export function validateLocator(locator: FestimLocator | undefined): string | undefined {
    if (locator === undefined) {
        return undefined;
    }
    if (!(LOCATOR_KINDS as readonly string[]).includes(locator.kind)) {
        return `Unsupported locator kind '${locator.kind}'; use x-le, x-ge, x-eq, x-between, isclose, or custom.`;
    }
    if (locator.kind === 'x-between') {
        if (
            locator.min === undefined ||
            locator.max === undefined ||
            !Number.isFinite(locator.min) ||
            !Number.isFinite(locator.max) ||
            !(locator.min < locator.max)
        ) {
            return 'An x-between locator needs finite bounds with min < max.';
        }
    } else if (locator.kind === 'custom') {
        if (typeof locator.expr !== 'string' || locator.expr.trim().length === 0) {
            return 'A custom locator needs a coordinate predicate (`lambda x:` body).';
        }
    } else if (locator.value === undefined || !Number.isFinite(locator.value)) {
        return 'A locator threshold must be a finite number (metres).';
    }
    if (locator.axis !== undefined && (!Number.isInteger(locator.axis) || locator.axis < 0)) {
        return 'The locator axis must be a non-negative integer (`x[0]` by default; `x[0]` is the radius in cylindrical/spherical systems).';
    }
    return undefined;
}

/**
 * Locator fallback finding: a single bare subdomain claims all entities; several
 * bare subdomains are refused with the solver message.
 */
export function locatorFallbackFinding(state: FestimState): string | undefined {
    if (meshKindOf(state) !== 'dolfinx') {
        return undefined;
    }
    const volumes = state.subdomains.filter((entry) => entry.kind === 'volume');
    const surfaces = state.subdomains.filter((entry) => entry.kind === 'surface');
    const bareVolumes = volumes.filter((entry) => entry.locator === undefined && entry.borders === undefined);
    const bareSurfaces = surfaces.filter((entry) => entry.locator === undefined && entry.x === undefined);
    if (bareVolumes.length > 1) {
        return 'Volume subdomain must have a locator if several subdomains are defined.';
    }
    if (bareSurfaces.length > 1) {
        return 'Surface subdomain must have a locator if several subdomains are defined.';
    }
    return undefined;
}

/** Disconnected-blocks gap coupling pointer (gaps couple through enclosures in the discontinuous family). */
export const DISCONNECTED_BLOCK_GAP_HINT =
    'Disconnected blocks leave their gaps uncoupled; couple a gap through a gas enclosure in the discontinuous problem family (see Enclosures).';

/** Whether a 1D vertex list is strictly increasing with at least two finite points. */
export function isValidVertexList(vertices: readonly number[] | undefined): boolean {
    if (!Array.isArray(vertices) || vertices.length < 2) {
        return false;
    }
    for (let index = 0; index < vertices.length; index += 1) {
        if (typeof vertices[index] !== 'number' || !Number.isFinite(vertices[index])) {
            return false;
        }
        if (index > 0 && !(vertices[index] > vertices[index - 1])) {
            return false;
        }
    }
    return true;
}

/** Validate one disconnected block (per-block vertices: at least two, strictly increasing). */
export function validateMeshBlock(block: readonly number[]): string | undefined {
    if (block.length < 2) {
        return 'Each disconnected block needs at least two vertices.';
    }
    if (!isValidVertexList(block)) {
        return 'Every block must be strictly increasing with finite vertices (metres).';
    }
    return undefined;
}

/** Validate the disconnected block set (per-block validity plus non-overlap). */
export function validateBlocks(blocks: readonly number[][]): string | undefined {
    if (blocks.length === 0) {
        return 'Disconnected blocks must be a non-empty list of vertex blocks.';
    }
    for (const block of blocks) {
        const error = validateMeshBlock(block);
        if (error !== undefined) {
            return error;
        }
    }
    const ordered = [...blocks].sort((a, b) => a[0] - b[0]);
    for (let index = 1; index < ordered.length; index += 1) {
        if (ordered[index][0] < ordered[index - 1][ordered[index - 1].length - 1]) {
            return 'Disconnected blocks must not overlap.';
        }
    }
    return undefined;
}

/** Coordinate-system/dimension guard shared by every mesh kind (`spherical` 1D-only, `cylindrical` 1D/2D-only). */
export function validateMeshKindCoords(coordinateSystem: string | undefined, meshDimension: number | undefined): string | undefined {
    if (meshDimension === undefined) {
        return undefined;
    }
    if (coordinateSystem === 'spherical' && meshDimension !== 1) {
        return 'Spherical coordinates are 1D-only.';
    }
    if (coordinateSystem === 'cylindrical' && meshDimension === 3) {
        return 'Cylindrical coordinates are 1D/2D-only.';
    }
    return undefined;
}

/** Persisted CAD selector links (sorted-selector ids, remesh-stability audit). */
export function regionLinksOf(state: FestimState): FestimRegionLink[] {
    return (state.regionLinks ?? []).map((entry) => ({ ...entry }));
}

/**
 * Region-links audit: mirrors the schema validator (sorted selector order so a
 * remesh never rebinds physics; unknown ids when subdomains exist).
 */
export function regionLinksAudit(state: FestimState): string[] {
    const findings: string[] = [];
    const links = state.regionLinks ?? [];
    const subdomainIds = new Set((state.subdomains ?? []).map((entry) => entry.id));
    const hasSubdomains = (state.subdomains ?? []).length > 0;
    let previous = '';
    let unsorted = false;
    for (const link of links) {
        if (hasSubdomains && !subdomainIds.has(link.id)) {
            findings.push(`Region selector '${link.selector}' points at unknown subdomain ${link.id}.`);
        }
        if (typeof link.selector === 'string' && link.selector < previous) {
            unsorted = true;
        }
        previous = link.selector;
    }
    if (unsorted) {
        findings.push('Region links are not in sorted selector order; a remesh assigns ids by sorted order.');
    }
    return findings;
}

/** Region-links remesh-stability note. */
export const REGION_LINKS_STABILITY_NOTE =
    'Region links map CAD selectors to subdomain `id` values in deterministic sorted-selector order, so a remesh never silently rebinds physics.';

// ============================================================================
// Surface-role boundary-condition hints
// ============================================================================

/** Boundary-condition suggestion derived from a CAD surface role. */
export type FestimSurfaceRoleHint = {
    kind: FestimBoundaryCondition['kind'];
    label: string;
    reason: string;
};

/**
 * Normalize a CAD surface role: case-insensitive, with `-`/`_`/spaces treated
 * as one separator (`Plasma Facing` → `plasma-facing`).
 */
export function normalizeSurfaceRole(role: string | undefined): string | undefined {
    if (typeof role !== 'string') {
        return undefined;
    }
    const normalized = role
        .trim()
        .toLowerCase()
        .replace(/[\s_]+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '');
    return normalized.length > 0 ? normalized : undefined;
}

const GAS_SIDE_ROLE_HINT: FestimSurfaceRoleHint = {
    kind: 'fixed-concentration',
    label: 'FixedConcentrationBC',
    reason: 'gas-side surface with a known mobile concentration'
};

const FLUX_SIDE_ROLE_HINT: FestimSurfaceRoleHint = {
    kind: 'particle-flux',
    label: 'ParticleFluxBC',
    reason: 'imposed permeation flux / vacuum side'
};

const SURFACE_ROLE_HINTS: Readonly<Record<string, FestimSurfaceRoleHint>> = {
    plasma: GAS_SIDE_ROLE_HINT,
    'plasma-facing': GAS_SIDE_ROLE_HINT,
    gas: GAS_SIDE_ROLE_HINT,
    front: GAS_SIDE_ROLE_HINT,
    coolant: FLUX_SIDE_ROLE_HINT,
    back: FLUX_SIDE_ROLE_HINT,
    vacuum: FLUX_SIDE_ROLE_HINT,
    'far-field': FLUX_SIDE_ROLE_HINT
};

/** Symmetry surfaces are natural no-flux boundaries; no BC is needed. */
export const SYMMETRY_SURFACE_HINT =
    'Symmetry surfaces are natural no-flux (zero-flux) boundaries; they need no boundary condition unless the physics changes.';

/** Whether a role selects the intentional natural no-flux boundary (`symmetry`). */
export function isSymmetrySurfaceRole(role: string | undefined): boolean {
    return normalizeSurfaceRole(role) === 'symmetry';
}

/**
 * Suggest a boundary-condition class for a CAD surface role.
 *
 * Only the documented gas-side/flux-side aliases map to a class; `symmetry`,
 * `wall`, `boundary`, and unknown roles stay inert and return `undefined`.
 * The caller applies a suggestion only after the user confirms it.
 */
export function suggestBoundaryConditionForRole(role: string | undefined): FestimSurfaceRoleHint | undefined {
    const normalized = normalizeSurfaceRole(role);
    return normalized !== undefined ? SURFACE_ROLE_HINTS[normalized] : undefined;
}

/** Validate an interface entry (exactly two subdomains; method on LTE; rates on reaction mode). */
export function validateInterface(entry: FestimInterfaceExt): string | undefined {
    const subdomains = entry.subdomains ?? [];
    if (subdomains.length !== 2) {
        return 'An interface couples exactly two subdomains; pick both sides.';
    }
    if ((entry.mode ?? 'lte') === 'lte') {
        if (entry.method !== 'penalty' && entry.method !== 'nitsche') {
            return 'Pick a penalty or Nitsche coupling method.';
        }
        if (entry.penaltyTerm !== undefined && (!Number.isFinite(entry.penaltyTerm) || entry.penaltyTerm <= 0)) {
            return 'The penalty term must be a positive number.';
        }
        return undefined;
    }
    if (entry.kPlus !== undefined && (!Number.isFinite(entry.kPlus) || entry.kPlus <= 0)) {
        return 'k_plus must be positive.';
    }
    if (entry.kMinus !== undefined && (!Number.isFinite(entry.kMinus) || entry.kMinus <= 0)) {
        return 'k_minus must be positive.';
    }
    return undefined;
}
