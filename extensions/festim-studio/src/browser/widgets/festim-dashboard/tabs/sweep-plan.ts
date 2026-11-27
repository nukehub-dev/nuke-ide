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
 * Pure bounded scalar-sweep planning for the Results tab.
 *
 * A sweep is a base case plus one scalar path (a solver setting, the constant
 * temperature, or a boundary-condition value) and up to eight distinct values.
 * Every value produces an independent state clone with a stable label and its
 * own run-directory name, so outputs and run-history entries stay attributable.
 * No mesh, CAD, or remote work is involved: the returned cases feed the same
 * local run queue and `runCase` path as any other run.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import * as path from 'path';
import type {
    FestimBoundaryCondition,
    FestimCheckpointImport,
    FestimState,
    FestimVelocityField
} from '../../../../common/festim-state-schema';

/** Scalar paths supported by the first sweep slice. */
export type FestimSweepPathKind =
    'settings-finalTime' | 'settings-atol' | 'settings-rtol' | 'temperature-constant' | 'boundary-condition-value';

/** One scalar path: a settings field, the constant temperature, or one BC id. */
export interface FestimSweepPath {
    /** Path family. */
    kind: FestimSweepPathKind;
    /** Boundary-condition id (`boundary-condition-value` only). */
    boundaryConditionId?: number;
}

/** A path offered by the sweep picker. */
export interface FestimSweepPathDescriptor {
    /** Path identity. */
    path: FestimSweepPath;
    /** Human-readable picker label. */
    label: string;
    /** Display unit, when the path has one. */
    unit?: string;
    /** Current case value, when it is a finite constant. */
    current?: number;
}

/** Input for {@link buildFestimSweepPlan}. */
export interface FestimSweepRequest {
    /** Scalar path to vary. */
    path: FestimSweepPath;
    /** Authored values; numeric strings (including scientific notation) are accepted. */
    values: readonly (number | string)[];
    /** Optional plan name (defaults to `<path> sweep`). */
    name?: string;
}

/** One prepared run in a sweep plan. */
export interface FestimSweepRun {
    /** Stable label such as `T=600K`; also the run-history label. */
    label: string;
    /** Applied scalar value. */
    value: number;
    /** Independent state clone with the value applied. */
    state: FestimState;
    /** Deterministic, filesystem-safe folder name, unique within the plan. */
    directoryName: string;
}

/** Result of planning a sweep; `runs` is empty whenever `errors` is non-empty. */
export interface FestimSweepPlan {
    /** Plan name shown in the Queue panel. */
    name: string;
    /** Requested scalar path. */
    path: FestimSweepPath;
    /** Human-readable path label. */
    pathLabel: string;
    /** Prepared runs in authored-value order. */
    runs: FestimSweepRun[];
    /** Blocking problems; a non-empty list disables enqueue. */
    errors: string[];
    /** Non-blocking notes (for example a value equal to the current case). */
    warnings: string[];
}

/** Maximum number of runs in one sweep plan. */
export const FESTIM_MAX_SWEEP_RUNS = 8;

const BOUNDARY_KIND_LABELS: Record<FestimBoundaryCondition['kind'], string> = {
    'fixed-concentration': 'fixed concentration',
    'fixed-temperature': 'fixed temperature',
    'particle-flux': 'particle flux',
    'heat-flux': 'heat flux',
    henry: 'Henry',
    sievert: 'Sievert',
    outflow: 'outflow',
    'surface-reaction': 'surface reaction'
};

/** Stable key for a sweep path (React keys and picker values). */
export function sweepPathKey(path: FestimSweepPath): string {
    return path.kind === 'boundary-condition-value' ? `${path.kind}:${path.boundaryConditionId ?? ''}` : path.kind;
}

/** Compact stable representation of a sweep value for labels. */
export function formatSweepValue(value: number): string {
    return Object.is(value, -0) ? '0' : String(value);
}

/** Filesystem-safe slug for plan and run directory names. */
export function sweepDirectorySlug(value: string): string {
    const slug = value
        .trim()
        .replace(/[^A-Za-z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '');
    return slug.length > 0 ? slug : 'sweep';
}

/** Human-readable boundary-condition name with its stable id. */
function boundaryConditionLabel(state: FestimState, id: number | undefined): string {
    const boundary = id !== undefined && Number.isInteger(id) ? state.boundaryConditions.find((entry) => entry.id === id) : undefined;
    if (boundary === undefined) {
        return id !== undefined ? `#${id}` : 'unknown';
    }
    const name = boundary.name?.trim();
    return name !== undefined && name.length > 0 ? `${name} (#${boundary.id})` : `${BOUNDARY_KIND_LABELS[boundary.kind]} (#${boundary.id})`;
}

/** Full path label used by the plan header, errors, and default plan name. */
export function describeSweepPath(state: FestimState, path: FestimSweepPath): string {
    switch (path.kind) {
        case 'settings-finalTime':
            return 'Final time';
        case 'settings-atol':
            return 'Absolute tolerance (atol)';
        case 'settings-rtol':
            return 'Relative tolerance (rtol)';
        case 'temperature-constant':
            return 'Constant temperature';
        case 'boundary-condition-value':
            return `${boundaryConditionLabel(state, path.boundaryConditionId)} value`;
    }
}

/** Current scalar value for a path when it is a finite constant. */
function currentSweepValue(state: FestimState, path: FestimSweepPath): number | undefined {
    switch (path.kind) {
        case 'settings-finalTime': {
            const value = state.settings.finalTime;
            return value !== undefined && Number.isFinite(value) ? value : undefined;
        }
        case 'settings-atol': {
            const value = state.settings.atol;
            return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
        }
        case 'settings-rtol': {
            const value = state.settings.rtol;
            return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
        }
        case 'temperature-constant': {
            const value = state.temperature.find((entry) => entry.kind === 'constant')?.value;
            return value !== undefined && Number.isFinite(value) ? value : undefined;
        }
        case 'boundary-condition-value': {
            const boundary =
                path.boundaryConditionId !== undefined
                    ? state.boundaryConditions.find((entry) => entry.id === path.boundaryConditionId)
                    : undefined;
            return typeof boundary?.value === 'number' && Number.isFinite(boundary.value) ? boundary.value : undefined;
        }
    }
}

/**
 * Scalar paths available for the current case. Callable tolerances, a
 * non-constant temperature, and non-numeric BC values are omitted because they
 * cannot be varied as scalars.
 */
export function listSweepPaths(state: FestimState): FestimSweepPathDescriptor[] {
    const paths: FestimSweepPathDescriptor[] = [];
    if (state.settings.transient === true) {
        const current = currentSweepValue(state, { kind: 'settings-finalTime' });
        paths.push(
            current !== undefined
                ? { path: { kind: 'settings-finalTime' }, label: 'Final time', unit: 's', current }
                : { path: { kind: 'settings-finalTime' }, label: 'Final time', unit: 's' }
        );
    }
    if (typeof state.settings.atol === 'number' && Number.isFinite(state.settings.atol)) {
        paths.push({ path: { kind: 'settings-atol' }, label: 'Absolute tolerance (atol)', current: state.settings.atol });
    }
    if (typeof state.settings.rtol === 'number' && Number.isFinite(state.settings.rtol)) {
        paths.push({ path: { kind: 'settings-rtol' }, label: 'Relative tolerance (rtol)', current: state.settings.rtol });
    }
    const temperature = state.temperature.find((entry) => entry.kind === 'constant');
    if (temperature !== undefined && temperature.value !== undefined && Number.isFinite(temperature.value)) {
        paths.push({ path: { kind: 'temperature-constant' }, label: 'Constant temperature', unit: 'K', current: temperature.value });
    }
    for (const boundary of state.boundaryConditions) {
        if (typeof boundary.value !== 'number' || !Number.isFinite(boundary.value)) {
            continue;
        }
        paths.push({
            path: { kind: 'boundary-condition-value', boundaryConditionId: boundary.id },
            label: `Boundary condition ${boundary.name?.trim() || `#${boundary.id}`}`,
            current: boundary.value
        });
    }
    return paths;
}

/** Stable run label for one value on one path. */
export function sweepRunLabel(path: FestimSweepPath, value: number): string {
    const formatted = formatSweepValue(value);
    switch (path.kind) {
        case 'settings-finalTime':
            return `finalTime=${formatted}s`;
        case 'settings-atol':
            return `atol=${formatted}`;
        case 'settings-rtol':
            return `rtol=${formatted}`;
        case 'temperature-constant':
            return `T=${formatted}K`;
        case 'boundary-condition-value':
            return `BC#${path.boundaryConditionId ?? '?'}=${formatted}`;
    }
}

/** Validate that the base case can be swept on this path. */
function validateSweepPath(state: FestimState, path: FestimSweepPath): string | undefined {
    switch (path.kind) {
        case 'settings-finalTime':
            if (state.settings.transient !== true) {
                return 'Final time only applies to transient problems; enable Transient in Settings first.';
            }
            return undefined;
        case 'settings-atol':
            return typeof state.settings.atol === 'number' && Number.isFinite(state.settings.atol)
                ? undefined
                : 'Absolute tolerance is a time-dependent expression; set a constant atol in Settings before sweeping it.';
        case 'settings-rtol':
            return typeof state.settings.rtol === 'number' && Number.isFinite(state.settings.rtol)
                ? undefined
                : 'Relative tolerance is a time-dependent expression; set a constant rtol in Settings before sweeping it.';
        case 'temperature-constant': {
            const temperature = state.temperature.find((entry) => entry.kind === 'constant');
            if (temperature === undefined) {
                return 'Set a constant temperature in Temperature & Heat before sweeping it.';
            }
            return temperature.value !== undefined && Number.isFinite(temperature.value)
                ? undefined
                : 'The constant temperature has no value; set one in Temperature & Heat before sweeping it.';
        }
        case 'boundary-condition-value': {
            if (path.boundaryConditionId === undefined || !Number.isInteger(path.boundaryConditionId)) {
                return 'Pick a boundary condition to sweep.';
            }
            const boundary = state.boundaryConditions.find((entry) => entry.id === path.boundaryConditionId);
            if (boundary === undefined) {
                return `Boundary condition #${path.boundaryConditionId} was not found.`;
            }
            return typeof boundary.value === 'number' && Number.isFinite(boundary.value)
                ? undefined
                : `Boundary condition ${boundaryConditionLabel(state, boundary.id)} has no constant value to sweep.`;
        }
    }
}

/** Validate one value against the path's physical/domain rules. */
function validateSweepValue(state: FestimState, path: FestimSweepPath, value: number): string | undefined {
    const formatted = formatSweepValue(value);
    switch (path.kind) {
        case 'settings-finalTime':
            return value > 0 ? undefined : `Final time must be positive (got ${formatted}).`;
        case 'settings-atol':
        case 'settings-rtol':
            return value > 0 ? undefined : `${describeSweepPath(state, path)} must be positive (got ${formatted}).`;
        case 'temperature-constant':
            return value > 0 ? undefined : `Temperature must be positive Kelvin (got ${formatted}).`;
        case 'boundary-condition-value': {
            const boundary =
                path.boundaryConditionId !== undefined
                    ? state.boundaryConditions.find((entry) => entry.id === path.boundaryConditionId)
                    : undefined;
            if (boundary?.kind === 'fixed-temperature' && value <= 0) {
                return `Fixed temperature must be positive Kelvin (got ${formatted}).`;
            }
            return undefined;
        }
    }
}

/** Deep-copy the case so each sweep run owns its state. */
function cloneState(state: FestimState): FestimState {
    return JSON.parse(JSON.stringify(state)) as FestimState;
}

/** Recognize POSIX, drive-letter, and UNC absolute paths without platform assumptions. */
function isAbsoluteInputPath(value: string): boolean {
    return path.isAbsolute(value) || /^[A-Za-z]:[\\/]/.test(value) || /^\\\\/.test(value);
}

/** Resolve one project-relative input against the project directory. */
function resolveInputPath(value: string | undefined, baseDirectory: string): string | undefined {
    if (value === undefined) {
        return undefined;
    }
    const trimmed = value.trim();
    if (trimmed.length === 0 || isAbsoluteInputPath(trimmed)) {
        return value;
    }
    return path.join(baseDirectory, trimmed);
}

/** Resolve a required checkpoint filename while preserving the descriptor. */
function resolveCheckpoint(checkpoint: FestimCheckpointImport, baseDirectory: string): FestimCheckpointImport {
    return { ...checkpoint, filename: resolveInputPath(checkpoint.filename, baseDirectory) ?? checkpoint.filename };
}

/**
 * Resolve project-relative input files against the project directory before a
 * sweep run executes in its own subfolder. Export filenames stay relative so
 * each run writes its outputs beside its own `model.py`.
 */
export function absolutizeSweepInputPaths(state: FestimState, baseDirectory: string): FestimState {
    const clone = cloneState(state);
    const base = baseDirectory.trim();
    if (base.length === 0) {
        return clone;
    }
    for (const mesh of clone.mesh) {
        mesh.volumeFile = resolveInputPath(mesh.volumeFile, base);
        mesh.facetFile = resolveInputPath(mesh.facetFile, base);
    }
    for (const temperature of clone.temperature) {
        temperature.file = resolveInputPath(temperature.file, base);
    }
    for (const condition of clone.initialConditions) {
        if (condition.checkpoint !== undefined) {
            condition.checkpoint = resolveCheckpoint(condition.checkpoint, base);
        }
    }
    for (const source of clone.sources) {
        if (source.checkpoint !== undefined) {
            source.checkpoint = resolveCheckpoint(source.checkpoint, base);
        }
    }
    for (const term of [...clone.driftTerms, ...(clone.advectionTerms ?? [])]) {
        const velocity = term.velocity;
        if (velocity === undefined || typeof velocity !== 'object' || !('filename' in velocity)) {
            continue;
        }
        const field = velocity as FestimVelocityField;
        if (field.filename !== undefined) {
            term.velocity = { ...field, filename: resolveInputPath(field.filename, base) ?? field.filename };
        }
    }
    return clone;
}

/** Apply one scalar value to a cloned case. */
function applySweepValue(state: FestimState, path: FestimSweepPath, value: number): void {
    switch (path.kind) {
        case 'settings-finalTime':
            state.settings.finalTime = value;
            return;
        case 'settings-atol':
            state.settings.atol = value;
            return;
        case 'settings-rtol':
            state.settings.rtol = value;
            return;
        case 'temperature-constant': {
            const temperature = state.temperature.find((entry) => entry.kind === 'constant');
            if (temperature !== undefined) {
                temperature.value = value;
            }
            return;
        }
        case 'boundary-condition-value': {
            const boundary =
                path.boundaryConditionId !== undefined
                    ? state.boundaryConditions.find((entry) => entry.id === path.boundaryConditionId)
                    : undefined;
            if (boundary !== undefined) {
                boundary.value = value;
            }
            return;
        }
    }
}

/** Parse one authored value while collecting a row-specific error. */
function parseSweepValue(raw: number | string, index: number, errors: string[]): number | undefined {
    if (typeof raw === 'number') {
        if (!Number.isFinite(raw)) {
            errors.push(`Value ${index + 1} must be a finite number.`);
            return undefined;
        }
        return raw;
    }
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
        errors.push(`Value ${index + 1} is empty.`);
        return undefined;
    }
    const value = Number(trimmed);
    if (!Number.isFinite(value)) {
        errors.push(`Value ${index + 1} (${trimmed}) is not a number.`);
        return undefined;
    }
    return value;
}

/**
 * Build a bounded, validated sweep plan from the current case.
 *
 * Empty, non-finite, duplicate, non-positive (where required), and
 * out-of-range value lists produce errors and no runs. A valid plan returns one
 * independent state clone per value with a stable label and directory name.
 */
export function buildFestimSweepPlan(base: FestimState, request: FestimSweepRequest): FestimSweepPlan {
    const path = request.path;
    const pathLabel = describeSweepPath(base, path);
    const requestedName = request.name?.trim();
    const name = requestedName !== undefined && requestedName.length > 0 ? requestedName : `${pathLabel} sweep`;
    const errors: string[] = [];
    const warnings: string[] = [];

    const pathError = validateSweepPath(base, path);
    if (pathError !== undefined) {
        errors.push(pathError);
    }
    if (request.values.length === 0) {
        errors.push('Add at least one value.');
    }
    if (request.values.length > FESTIM_MAX_SWEEP_RUNS) {
        errors.push(`A sweep runs at most ${FESTIM_MAX_SWEEP_RUNS} values; remove ${request.values.length - FESTIM_MAX_SWEEP_RUNS}.`);
    }

    const parsed: number[] = [];
    request.values.forEach((raw, index) => {
        const value = parseSweepValue(raw, index, errors);
        if (value === undefined) {
            return;
        }
        const valueError = validateSweepValue(base, path, value);
        if (valueError !== undefined) {
            errors.push(valueError);
            return;
        }
        parsed.push(value);
    });

    const seen = new Set<number>();
    for (const value of parsed) {
        if (seen.has(value)) {
            errors.push(`Values must be unique; ${formatSweepValue(value)} is repeated.`);
        } else {
            seen.add(value);
        }
    }

    const current = currentSweepValue(base, path);
    if (current !== undefined && seen.has(current) && errors.length === 0) {
        warnings.push(`The value ${formatSweepValue(current)} matches the current case; that run duplicates the base.`);
    }

    if (errors.length > 0) {
        return { name, path, pathLabel, runs: [], errors, warnings };
    }

    const runs = parsed.map((value, index): FestimSweepRun => {
        const state = cloneState(base);
        applySweepValue(state, path, value);
        const label = sweepRunLabel(path, value);
        return {
            label,
            value,
            state,
            directoryName: `run-${String(index + 1).padStart(2, '0')}-${sweepDirectorySlug(label)}`
        };
    });
    return { name, path, pathLabel, runs, errors, warnings };
}
