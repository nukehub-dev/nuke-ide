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

/**
 * Curated fitting parameter allow-list for the TDS fit dialog.
 *
 * The Python service is authoritative for execution; this module mirrors the
 * same path vocabulary so the UI can enumerate numeric fields, suggest bounds,
 * and apply a best-fit parameter set to a deep-copied case without touching
 * the active project. Keep the field lists in sync with `python/tds_fitting.py`.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import type { FestimState } from '../../../../common/festim-state-schema';

/** State collection that owns a fit parameter. */
export type FestimFitCollection =
    'materials' | 'implicitSpecies' | 'reactions' | 'traps' | 'boundaryConditions' | 'sources' | 'temperature';

/** One numeric field the fit service accepts. */
export interface FestimFitFieldSpec {
    /** Field name on the owning entry. */
    readonly field: string;
    /** Human-readable field label. */
    readonly label: string;
    /** Physical sanity domain used by the backend. */
    readonly domainMin: number;
    /** Physical sanity domain used by the backend. */
    readonly domainMax: number;
}

/** Fields accepted per collection (mirrors `tds_fitting._FIT_FIELDS`). */
export const FESTIM_FIT_FIELDS: Readonly<Record<FestimFitCollection, readonly FestimFitFieldSpec[]>> = {
    materials: [
        { field: 'd0', label: 'D₀', domainMin: 0, domainMax: 1e12 },
        { field: 'eD', label: 'E_D', domainMin: 0, domainMax: 5 },
        { field: 'kS0', label: 'K_S₀', domainMin: 0, domainMax: 1e40 },
        { field: 'eKS', label: 'E_K_S', domainMin: 0, domainMax: 5 }
    ],
    implicitSpecies: [{ field: 'n', label: 'trap density n', domainMin: 0, domainMax: 1e40 }],
    reactions: [
        { field: 'k0', label: 'k₀', domainMin: 0, domainMax: 1e40 },
        { field: 'eK', label: 'E_k', domainMin: 0, domainMax: 5 },
        { field: 'p0', label: 'p₀', domainMin: 0, domainMax: 1e40 },
        { field: 'eP', label: 'E_p', domainMin: 0, domainMax: 5 }
    ],
    traps: [
        { field: 'k0', label: 'k₀', domainMin: 0, domainMax: 1e40 },
        { field: 'eK', label: 'E_k', domainMin: 0, domainMax: 5 },
        { field: 'p0', label: 'p₀', domainMin: 0, domainMax: 1e40 },
        { field: 'eP', label: 'E_p', domainMin: 0, domainMax: 5 },
        { field: 'n', label: 'trap density n', domainMin: 0, domainMax: 1e40 }
    ],
    boundaryConditions: [{ field: 'value', label: 'value', domainMin: -1e30, domainMax: 1e30 }],
    sources: [{ field: 'value', label: 'value', domainMin: -1e30, domainMax: 1e30 }],
    temperature: [{ field: 'value', label: 'temperature', domainMin: 1, domainMax: 1e6 }]
};

/** One selectable fit parameter with its current value and suggested bounds. */
export interface FestimFitParameterOption {
    /** Allow-listed state path (`<collection>.<id>.<field>`). */
    readonly path: string;
    /** Owning collection. */
    readonly collection: FestimFitCollection;
    /** Entry id. */
    readonly id: number;
    /** Field name. */
    readonly field: string;
    /** Human-readable label for the table. */
    readonly label: string;
    /** Group label for the table. */
    readonly group: string;
    /** Current numeric value. */
    readonly current: number;
    /** Suggested lower bound. */
    readonly min: number;
    /** Suggested upper bound. */
    readonly max: number;
}

/** Human labels per collection. */
const COLLECTION_LABELS: Readonly<Record<FestimFitCollection, string>> = {
    materials: 'Materials',
    implicitSpecies: 'Implicit species',
    reactions: 'Reactions',
    traps: 'Traps',
    boundaryConditions: 'Boundary conditions',
    sources: 'Sources',
    temperature: 'Temperature'
};

/** Whether a value is a usable finite number. */
function finite(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

/** Suggested bounds around the current value; the user may edit them. */
export function suggestFestimFitBounds(path: string, current: number): { min: number; max: number } {
    const parsed = parseFestimFitPath(path);
    const spec = parsed !== undefined ? FESTIM_FIT_FIELDS[parsed.collection].find((entry) => entry.field === parsed.field) : undefined;
    if (spec === undefined) {
        return { min: Math.min(0, current), max: Math.max(1, current) };
    }
    if (parsed?.collection === 'temperature') {
        return { min: Math.max(spec.domainMin, current - 50), max: Math.min(spec.domainMax, current + 50) };
    }
    if (parsed?.collection === 'boundaryConditions' || parsed?.collection === 'sources') {
        return current === 0 ? { min: -1, max: 1 } : { min: current - Math.abs(current), max: current + Math.abs(current) };
    }
    if (spec.field.startsWith('e') || spec.field === 'eKS' || spec.field === 'eD' || spec.field === 'eK' || spec.field === 'eP') {
        return {
            min: Math.max(spec.domainMin, current - 0.2),
            max: Math.min(spec.domainMax, current + 0.2)
        };
    }
    if (current === 0) {
        return { min: spec.domainMin, max: Math.min(spec.domainMax, 1) };
    }
    const low = current * 0.2;
    const high = current * 5;
    return {
        min: Math.max(spec.domainMin, Math.min(low, high)),
        max: Math.min(spec.domainMax, Math.max(low, high))
    };
}

/** Parse an allow-listed path into its collection/id/field parts. */
export function parseFestimFitPath(path: string): { collection: FestimFitCollection; id: number; field: string } | undefined {
    const match = /^([A-Za-z]+)\.(\d+)\.([A-Za-z0-9]+)$/.exec(path);
    if (match === null) {
        return undefined;
    }
    const collection = match[1] as FestimFitCollection;
    const fields = FESTIM_FIT_FIELDS[collection];
    if (fields === undefined || !fields.some((entry) => entry.field === match[3])) {
        return undefined;
    }
    return { collection, id: Number(match[2]), field: match[3] };
}

/** Read one allow-listed numeric parameter from a state. */
export function readFestimFitParameter(state: FestimState, path: string): number | undefined {
    const parsed = parseFestimFitPath(path);
    if (parsed === undefined) {
        return undefined;
    }
    const entries = (state as unknown as Record<string, unknown>)[parsed.collection];
    if (!Array.isArray(entries)) {
        return undefined;
    }
    const entry = entries.find((candidate): candidate is Record<string, unknown> => {
        return typeof candidate === 'object' && candidate !== null && (candidate as Record<string, unknown>).id === parsed.id;
    });
    if (entry === undefined) {
        return undefined;
    }
    return finite(entry[parsed.field]) ? (entry[parsed.field] as number) : undefined;
}

/**
 * Enumerate every numeric allow-listed parameter currently present in a case.
 * Callable/missing values are omitted so the table never offers a row the
 * backend would reject.
 */
export function listFestimFitParameters(state: FestimState): FestimFitParameterOption[] {
    const options: FestimFitParameterOption[] = [];
    for (const collection of Object.keys(FESTIM_FIT_FIELDS) as FestimFitCollection[]) {
        if (collection === 'temperature') {
            const entry = state.temperature[0];
            if (entry === undefined || entry.kind !== 'constant' || !finite(entry.value)) {
                continue;
            }
            options.push(buildOption(collection, entry.id, entry.value, 'temperature', 'Temperature'));
            continue;
        }
        const entries = (state as unknown as Record<string, unknown>)[collection];
        if (!Array.isArray(entries)) {
            continue;
        }
        for (const entry of entries as Array<Record<string, unknown>>) {
            const id = entry['id'];
            if (typeof id !== 'number' || !Number.isInteger(id)) {
                continue;
            }
            const name =
                typeof entry['name'] === 'string' && entry['name'].length > 0 ? entry['name'] : `${COLLECTION_LABELS[collection]} ${id}`;
            for (const spec of FESTIM_FIT_FIELDS[collection]) {
                const value = entry[spec.field];
                if (finite(value)) {
                    options.push(buildOption(collection, id, value, spec.field, `${COLLECTION_LABELS[collection]} · ${name}`));
                }
            }
        }
    }
    return options;
}

/** Build one option with suggested bounds. */
function buildOption(collection: FestimFitCollection, id: number, current: number, field: string, group: string): FestimFitParameterOption {
    const path = `${collection}.${id}.${field}`;
    const spec = FESTIM_FIT_FIELDS[collection].find((entry) => entry.field === field);
    const label = spec !== undefined ? `${spec.label} (${collection}.${id})` : `${field} (${collection}.${id})`;
    const bounds = suggestFestimFitBounds(path, current);
    return { path, collection, id, field, label, group, current, min: bounds.min, max: bounds.max };
}

/**
 * Apply fitted values to a mutable state copy.
 * @throws Error when a path is not allow-listed, missing, or non-numeric.
 */
export function applyFestimFitParameters(state: FestimState, values: Readonly<Record<string, number>>): FestimState {
    for (const [path, value] of Object.entries(values)) {
        if (!Number.isFinite(value)) {
            throw new Error(`Fit parameter ${path} must be a finite number.`);
        }
        const parsed = parseFestimFitPath(path);
        if (parsed === undefined) {
            throw new Error(`Fit parameter ${path} is not in the allow-list.`);
        }
        const entries = (state as unknown as Record<string, unknown>)[parsed.collection];
        if (!Array.isArray(entries)) {
            throw new Error(`Fit parameter ${path} has no ${parsed.collection} entries.`);
        }
        const entry = entries.find(
            (candidate): candidate is Record<string, unknown> =>
                typeof candidate === 'object' && candidate !== null && (candidate as Record<string, unknown>).id === parsed.id
        );
        if (entry === undefined) {
            throw new Error(`Fit parameter ${path} does not match an entry.`);
        }
        if (parsed.collection === 'temperature' && entry['kind'] !== 'constant') {
            throw new Error('Only a constant temperature value can be fitted.');
        }
        const current = entry[parsed.field];
        if (!finite(current)) {
            throw new Error(`Fit parameter ${path} is not a numeric value.`);
        }
        entry[parsed.field] = value;
    }
    return state;
}

/**
 * Build a new unsaved case copy with the best-fit parameters applied.
 * The input state is never mutated and its run history is cleared (the fit
 * copy has no run artifacts of its own).
 */
export function buildFestimFitCopy(state: FestimState, values: Readonly<Record<string, number>>): FestimState {
    const copy = JSON.parse(JSON.stringify(state)) as FestimState;
    applyFestimFitParameters(copy, values);
    const now = new Date().toISOString();
    copy.metadata = {
        ...copy.metadata,
        name: copy.metadata.name.trim().length > 0 ? `${copy.metadata.name} (fit copy)` : 'FESTIM fit copy',
        modified: now
    };
    copy.runHistory = [];
    return copy;
}
