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
 * FESTIM scoped authoring adapters.
 *
 * One registry maps each authoring scope added after the original six
 * (sources, initial conditions, temperature, heat and coupled problems, drift
 * terms, interfaces, manifolds, exports) to a small adapter that reads,
 * writes, and builds that slice. Capabilities stay scope-agnostic: preview,
 * apply, undo, and finding fixes all route through the registry instead of a
 * per-scope switch.
 *
 * Adapters only edit the NukeIDE `.nuke-festim` schema. They resolve ids from
 * the current state, never invent physics, and leave the authoritative
 * validation to `validateFestimState` on the full candidate. A `null` value in
 * an update removes the optional field, so a checkpoint can replace a stale
 * constant without a second call.
 *
 * @module festim-studio/browser/capabilities
 */

import type { NukeChange } from 'nuke-core/lib/common/nuke-capability-protocol';
import {
    FestimCheckpointImport,
    FestimCoupledProblem,
    FestimDriftTerm,
    FestimExport,
    FestimHeatProblem,
    FestimInitialCondition,
    FestimInterface,
    FestimSource,
    FestimState,
    FestimSubdomain,
    FestimTemperatureDefinition,
    FestimVelocityField,
    inferCheckpointBackend,
    normalizeFestimExportTimes
} from '../../common/festim-state-schema';
import type { FestimChangeScope } from './festim-change-proposal-service';

/** Maximum number of actions accepted by one scoped preview. */
export const FESTIM_SCOPE_ACTION_LIMIT = 20;

/** One scope adapter: the only place that knows a collection's editable fields. */
export interface FestimScopeAdapter {
    /** Scope served by this adapter. */
    readonly scope: FestimChangeScope;
    /** Deep-cloned snapshot of the scope slice. */
    read(state: FestimState): unknown;
    /** Write the slice into a state copy (never the live state). */
    write(state: FestimState, slice: unknown): void;
    /** Build the post-edit slice and the path-level diff from one input record. */
    build(state: FestimState, input: unknown): { changes: NukeChange[]; after: unknown; summary?: string };
    /** Optional extra scope check run before a preview is stored. */
    validate?(state: FestimState): string | undefined;
}

function clone<T>(value: T): T {
    return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

function asRecord(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function isPositiveInteger(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

function isFiniteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

function isNonEmptyString(value: unknown): value is string {
    return typeof value === 'string' && value.trim().length > 0;
}

function rawFileError(record: Record<string, unknown>): string | undefined {
    for (const key of ['modelPy', 'model_py', 'script', 'shell', 'command', 'exec']) {
        if (record[key] !== undefined) {
            return 'Raw model.py and shell commands cannot be authored; edit the case schema instead.';
        }
    }
    return undefined;
}

function scopeLabel(scope: FestimChangeScope): string {
    switch (scope) {
        case 'sources':
            return 'source';
        case 'initialConditions':
            return 'initial condition';
        case 'temperature':
            return 'temperature definition';
        case 'heatProblem':
            return 'heat problem';
        case 'coupledProblem':
            return 'coupled problem';
        case 'driftTerms':
            return 'drift term';
        case 'interfaces':
            return 'interface';
        case 'manifolds':
            return 'manifold';
        case 'exports':
            return 'export';
        default:
            return scope;
    }
}

/** Read the action list of a scoped preview; each entry is a plain object. */
function readActions(input: unknown, scope: FestimChangeScope): Record<string, unknown>[] {
    const record = asRecord(input);
    const raw = record['actions'];
    if (!Array.isArray(raw)) {
        throw new Error(`Provide an actions array with 1 to ${FESTIM_SCOPE_ACTION_LIMIT} ${scopeLabel(scope)} actions.`);
    }
    if (raw.length < 1 || raw.length > FESTIM_SCOPE_ACTION_LIMIT) {
        throw new Error(`Provide between 1 and ${FESTIM_SCOPE_ACTION_LIMIT} ${scopeLabel(scope)} actions.`);
    }
    return raw.map((entry) => {
        if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
            throw new Error('Each action must be an object.');
        }
        const action = entry as Record<string, unknown>;
        const rawError = rawFileError(action);
        if (rawError) {
            throw new Error(rawError);
        }
        return action;
    });
}

/** Read one target id from an action, tolerating the short `id` alias. */
function readTargetId(action: Record<string, unknown>, keys: readonly string[]): number | undefined {
    for (const key of keys) {
        if (typeof action[key] === 'number') {
            return action[key] as number;
        }
    }
    return undefined;
}

/** Merge updates over an entry; an explicit `null` removes the optional field. */
function mergeUpdates(current: Record<string, unknown>, updates: Record<string, unknown>): Record<string, unknown> {
    const merged: Record<string, unknown> = { ...current };
    for (const [key, value] of Object.entries(updates)) {
        if (value === null) {
            delete merged[key];
        } else {
            merged[key] = clone(value);
        }
    }
    return merged;
}

/** Deep equality that treats missing keys and undefined as equal. */
function valuesEqual(left: unknown, right: unknown): boolean {
    if (Object.is(left, right)) {
        return true;
    }
    if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) {
        return false;
    }
    if (Array.isArray(left) || Array.isArray(right)) {
        return (
            Array.isArray(left) &&
            Array.isArray(right) &&
            left.length === right.length &&
            left.every((value, index) => valuesEqual(value, right[index]))
        );
    }
    const leftKeys = Object.keys(left as Record<string, unknown>).filter((key) => (left as Record<string, unknown>)[key] !== undefined);
    const rightKeys = Object.keys(right as Record<string, unknown>).filter((key) => (right as Record<string, unknown>)[key] !== undefined);
    if (leftKeys.length !== rightKeys.length) {
        return false;
    }
    return leftKeys.every((key) => valuesEqual((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]));
}

/** Next positive integer id for a collection. */
function nextEntryId(entries: ReadonlyArray<{ id: number }>): number {
    const ids = entries.map((entry) => entry.id).filter((id) => Number.isInteger(id) && id >= 1);
    return ids.length > 0 ? Math.max(...ids) + 1 : 1;
}

/**
 * Next id free in the facet namespace (surface subdomains, manifolds, and
 * interfaces share it), mirrored from the dashboard helper.
 */
function nextFacetId(state: FestimState): number {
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
    return nextEntryId(ids.map((id) => ({ id })));
}

/** Mesh dimension implied by the state (XDMF defaults to 3). */
function meshDimensionOf(state: FestimState): number {
    const mesh = state.mesh?.[0];
    if (mesh?.meshDimension !== undefined && Number.isInteger(mesh.meshDimension) && mesh.meshDimension >= 1 && mesh.meshDimension <= 3) {
        return mesh.meshDimension;
    }
    return mesh?.kind === 'mesh1d' ? 1 : 3;
}

/** Diff two id-bearing arrays by id. */
function diffEntries(
    before: readonly Record<string, unknown>[],
    after: readonly Record<string, unknown>[],
    scope: FestimChangeScope,
    labelFor: (entry: Record<string, unknown>) => string
): NukeChange[] {
    const beforeById = new Map<number, Record<string, unknown>>();
    for (const entry of before) {
        beforeById.set(Number(entry.id), entry);
    }
    const afterById = new Map<number, Record<string, unknown>>();
    for (const entry of after) {
        afterById.set(Number(entry.id), entry);
    }
    const noun = scopeLabel(scope);
    const changes: NukeChange[] = [];
    for (const [id, afterEntry] of afterById) {
        const beforeEntry = beforeById.get(id);
        if (!beforeEntry) {
            changes.push({
                path: `${scope}.${id}`,
                label: `Add ${noun} ${labelFor(afterEntry)}`,
                kind: 'add',
                after: clone(afterEntry)
            });
        } else if (!valuesEqual(beforeEntry, afterEntry)) {
            changes.push({
                path: `${scope}.${id}`,
                label: `Update ${noun} ${labelFor(afterEntry)}`,
                kind: 'update',
                before: clone(beforeEntry),
                after: clone(afterEntry)
            });
        }
    }
    for (const [id, beforeEntry] of beforeById) {
        if (!afterById.has(id)) {
            changes.push({
                path: `${scope}.${id}`,
                label: `Remove ${noun} ${labelFor(beforeEntry)}`,
                kind: 'remove',
                before: clone(beforeEntry)
            });
        }
    }
    return changes;
}

function defaultEntryLabel(entry: Record<string, unknown>): string {
    return String(entry.name ?? entry.kind ?? entry.id);
}

// ============================================================================
// Values and callables
// ============================================================================

const CALLABLE_KINDS = ['callable', 'spatial', 'conditional'] as const;

/** Validate a number, a bare expression, or a callable descriptor. */
function validateValue(value: unknown, label: string, allowedArgs: readonly string[]): string | undefined {
    if (value === undefined) {
        return undefined;
    }
    if (typeof value === 'number') {
        return Number.isFinite(value) ? undefined : `${label} must be a finite number.`;
    }
    if (typeof value === 'string') {
        return value.trim().length > 0 ? undefined : `${label} must be a non-empty expression.`;
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return `${label} must be a finite number, a non-empty expression, or a callable descriptor.`;
    }
    const record = value as Record<string, unknown>;
    const kind = record['kind'];
    if (typeof record['expr'] !== 'string' || record['expr'].trim().length === 0) {
        return `${label} callable needs a non-empty expr.`;
    }
    const expr = record['expr'] as string;
    if (kind === 'tCallable') {
        if (/\b[xXT]\b/.test(expr) || expr.includes('x[')) {
            return `${label} must be a t-only callable; x and T are not allowed.`;
        }
        return allowedArgs.includes('t') ? undefined : `${label} does not allow a time callable.`;
    }
    if (kind !== undefined && (typeof kind !== 'string' || !(CALLABLE_KINDS as readonly string[]).includes(kind))) {
        return `${label} callable kind must be callable, spatial, conditional, or tCallable.`;
    }
    const args = record['args'];
    if (args !== undefined) {
        if (!Array.isArray(args) || !args.every((arg) => typeof arg === 'string')) {
            return `${label} callable args must be a list of x, t, and/or T.`;
        }
        const unsupported = args.find((arg) => !allowedArgs.includes(arg as string));
        if (unsupported !== undefined) {
            return `${label} does not allow the '${String(unsupported)}' callable argument; use ${allowedArgs.join(', ')}.`;
        }
        if (args.length === 1 && args[0] === 't' && (/\b[xXT]\b/.test(expr) || expr.includes('x['))) {
            return `${label} is a t-only callable; x and T are not allowed.`;
        }
    }
    return undefined;
}

/** Whether a value carries any value/expression content. */
function hasValueContent(value: unknown): boolean {
    return value !== undefined && value !== null;
}

/** Whether a species-dependent map has entries. */
function hasSpeciesDependentValue(value: unknown): boolean {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value as Record<string, unknown>).length > 0;
}

/** Validate a species-dependent value map. */
function validateSpeciesDependentValue(value: unknown, label: string, allowedArgs: readonly string[]): string | undefined {
    if (value === undefined) {
        return undefined;
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return `${label} must map callable argument names to values.`;
    }
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
        if (key.trim().length === 0) {
            return `${label} has an empty species-dependent key.`;
        }
        const error = validateValue(entry, `${label}.${key}`, allowedArgs);
        if (error) {
            return error;
        }
    }
    return undefined;
}

/** Validate a checkpoint import descriptor. */
function validateCheckpoint(value: unknown, label: string, requireName: boolean): string | undefined {
    if (value === undefined) {
        return undefined;
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return `${label}.checkpoint must be an object with a filename.`;
    }
    const checkpoint = value as FestimCheckpointImport;
    if (!isNonEmptyString(checkpoint.filename)) {
        return `${label}.checkpoint needs a .bp or .h5 filename.`;
    }
    const filename = checkpoint.filename.trim().toLowerCase();
    if (!filename.endsWith('.bp') && !filename.endsWith('.h5')) {
        return `${label}.checkpoint must point at a checkpoint file (.bp or .h5), not a visualisation file.`;
    }
    const inferred = inferCheckpointBackend(filename);
    if (checkpoint.backend !== undefined && checkpoint.backend !== 'adios2' && checkpoint.backend !== 'h5py') {
        return `${label}.checkpoint backend must be adios2 or h5py.`;
    }
    if (checkpoint.backend !== undefined && inferred !== undefined && checkpoint.backend !== inferred) {
        return `${label}.checkpoint backend ${checkpoint.backend} does not match the ${inferred === 'h5py' ? '.h5' : '.bp'} file.`;
    }
    if (requireName && !isNonEmptyString(checkpoint.name)) {
        return `${label}.checkpoint needs the stored function name.`;
    }
    if (checkpoint.timestamp !== undefined && (!isFiniteNumber(checkpoint.timestamp) || checkpoint.timestamp < 0)) {
        return `${label}.checkpoint timestamp must be a finite number greater than or equal to 0.`;
    }
    if (checkpoint.order !== undefined && (!Number.isInteger(checkpoint.order) || checkpoint.order < 0)) {
        return `${label}.checkpoint order must be a non-negative integer.`;
    }
    if (checkpoint.family !== undefined && !isNonEmptyString(checkpoint.family)) {
        return `${label}.checkpoint family must be a non-empty string.`;
    }
    if (checkpoint.meshId !== undefined && !isPositiveInteger(checkpoint.meshId)) {
        return `${label}.checkpoint meshId must be a positive integer.`;
    }
    return undefined;
}

/** Detect a temperature-dependent heat source callable. */
function heatSourceDependsOnTemperature(value: unknown): boolean {
    if (typeof value === 'string') {
        return /\bT\b/.test(value);
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return false;
    }
    const record = value as Record<string, unknown>;
    const expr = typeof record['expr'] === 'string' ? record['expr'] : '';
    const args = Array.isArray(record['args']) ? record['args'] : [];
    return args.includes('T') || /\bT\b/.test(expr);
}

// ============================================================================
// Generic array-scope builder
// ============================================================================

interface CollectionAdapterSpec<T extends { id: number }> {
    scope: FestimChangeScope;
    collection: (state: FestimState) => T[];
    noun: string;
    idKeys: readonly string[];
    payloadKey: string;
    editable: readonly string[];
    allowAdd: boolean;
    allowRemove: boolean;
    maxEntries?: number;
    /** Rejection message when an update tries to change `kind`. */
    immutableKindMessage?: string;
    nextId?(state: FestimState, entries: readonly T[]): number;
    /** Merge an update over the current entry; the default removes `null` fields. */
    mergeEntry?(current: Record<string, unknown>, updates: Record<string, unknown>, state: FestimState): Record<string, unknown>;
    /** Normalize a newly added entry before validation and storage. */
    normalizeAdd?(entry: Record<string, unknown>, state: FestimState): Record<string, unknown>;
    validateUpdate?(current: Record<string, unknown>, updates: Record<string, unknown>, state: FestimState): string | undefined;
    validateAdd?(entry: Record<string, unknown>, state: FestimState): string | undefined;
    validateMerged?(entry: Record<string, unknown>, state: FestimState): string | undefined;
}

/**
 * Build one collection scope from update/add/remove actions.
 *
 * @returns The post-edit array and its path-level diff.
 */
function buildCollectionActions<T extends { id: number }>(
    state: FestimState,
    input: unknown,
    spec: CollectionAdapterSpec<T>
): { after: T[]; changes: NukeChange[] } {
    const actions = readActions(input, spec.scope);
    const before = clone(spec.collection(state)) as unknown as Array<Record<string, unknown>>;
    const working = clone(before) as Array<Record<string, unknown>>;
    const seen = new Set<string>();

    for (const actionRecord of actions) {
        const action = actionRecord['action'];
        if (action === 'update') {
            const targetId = readTargetId(actionRecord, spec.idKeys);
            if (!isPositiveInteger(targetId)) {
                throw new Error(`Each update action needs a positive integer ${spec.idKeys[0]}.`);
            }
            const targetKey = `update:${targetId}`;
            if (seen.has(targetKey)) {
                throw new Error(`Each ${spec.noun} can only be changed once per preview.`);
            }
            seen.add(targetKey);
            const index = working.findIndex((entry) => Number(entry.id) === targetId);
            if (index < 0) {
                throw new Error(`${capitalize(spec.noun)} ${targetId} does not exist.`);
            }
            const updates = actionRecord['updates'];
            if (updates === null || typeof updates !== 'object' || Array.isArray(updates)) {
                throw new Error(`Update for ${spec.noun} ${targetId} needs an updates object.`);
            }
            const updateRecord = updates as Record<string, unknown>;
            if (Object.keys(updateRecord).length === 0) {
                throw new Error('Each update needs at least one editable field.');
            }
            if ('id' in updateRecord) {
                throw new Error('The id is assigned automatically and cannot be set.');
            }
            if ('kind' in updateRecord && spec.immutableKindMessage !== undefined) {
                throw new Error(spec.immutableKindMessage);
            }
            for (const key of Object.keys(updateRecord)) {
                if (!spec.editable.includes(key)) {
                    throw new Error(`${key} is not an editable ${spec.noun} field.`);
                }
            }
            const error = spec.validateUpdate?.(working[index], updateRecord, state);
            if (error) {
                throw new Error(error);
            }
            const merged = spec.mergeEntry?.(working[index], updateRecord, state) ?? mergeUpdates(working[index], updateRecord);
            const mergedError = spec.validateMerged?.(merged, state);
            if (mergedError) {
                throw new Error(mergedError);
            }
            working[index] = merged;
        } else if (action === 'add') {
            if (!spec.allowAdd) {
                throw new Error(`${capitalize(spec.noun)} entries cannot be added through this scope.`);
            }
            if (spec.maxEntries !== undefined && working.length >= spec.maxEntries) {
                throw new Error(
                    `A FESTIM case allows at most ${spec.maxEntries} ${spec.noun}; update or remove the existing entry instead.`
                );
            }
            const payload = actionRecord[spec.payloadKey];
            if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
                throw new Error(`Each add action needs a ${spec.payloadKey} object.`);
            }
            const payloadRecord = payload as Record<string, unknown>;
            if ('id' in payloadRecord) {
                throw new Error('The id is assigned automatically and cannot be set.');
            }
            let candidateId =
                spec.nextId !== undefined
                    ? spec.nextId(state, working as unknown as T[])
                    : nextEntryId(working.map((entry) => ({ id: Number(entry.id) })));
            while (working.some((entry) => Number(entry.id) === candidateId)) {
                candidateId += 1;
            }
            let added: Record<string, unknown> = { ...clone(payloadRecord), id: candidateId };
            const error = spec.validateAdd?.(added, state);
            if (error) {
                throw new Error(error);
            }
            added = spec.normalizeAdd?.(added, state) ?? added;
            const mergedError = spec.validateMerged?.(added, state);
            if (mergedError) {
                throw new Error(mergedError);
            }
            working.push(added);
        } else if (action === 'remove') {
            if (!spec.allowRemove) {
                throw new Error(`${capitalize(spec.noun)} entries cannot be removed through this scope.`);
            }
            const targetId = readTargetId(actionRecord, spec.idKeys);
            if (!isPositiveInteger(targetId)) {
                throw new Error(`Each remove action needs a positive integer ${spec.idKeys[0]}.`);
            }
            const targetKey = `remove:${targetId}`;
            if (seen.has(targetKey)) {
                throw new Error(`Each ${spec.noun} can only be changed once per preview.`);
            }
            seen.add(targetKey);
            const index = working.findIndex((entry) => Number(entry.id) === targetId);
            if (index < 0) {
                throw new Error(`${capitalize(spec.noun)} ${targetId} does not exist.`);
            }
            if (spec.maxEntries === 0) {
                throw new Error(`${capitalize(spec.noun)} entries cannot be removed through this scope.`);
            }
            working.splice(index, 1);
        } else {
            throw new Error('Each action must be update, add, or remove.');
        }
    }

    const changes = diffEntries(before, working, spec.scope, defaultEntryLabel);
    if (changes.length === 0) {
        throw new Error('The requested edits would not change the case.');
    }
    return { after: working as unknown as T[], changes };
}

function capitalize(value: string): string {
    return value.length > 0 ? `${value.slice(0, 1).toUpperCase()}${value.slice(1)}` : value;
}

/** Read a collection from a state field that may be missing in a hand-written case. */
function collectionOf<T>(state: FestimState, key: keyof FestimState): T[] {
    const value = state[key] as unknown;
    return Array.isArray(value) ? (clone(value) as T[]) : [];
}

/** Validate one volume id against the current state. */
function volumeSubdomain(state: FestimState, id: number): FestimSubdomain | undefined {
    return (state.subdomains ?? []).find((entry) => entry.kind === 'volume' && entry.id === id);
}

/** Whether a species id exists in the current state. */
function speciesExists(state: FestimState, id: number): boolean {
    return (state.species ?? []).some((entry) => entry.id === id);
}

/** Whether a material id exists in the current state. */
function materialExists(state: FestimState, id: number): boolean {
    return (state.materials ?? []).some((entry) => entry.id === id);
}

/** Whether a reaction id exists in the current state. */
function reactionExists(state: FestimState, id: number): boolean {
    return (state.reactions ?? []).some((entry) => entry.id === id);
}

// ============================================================================
// Settings patches (heat and coupled problems)
// ============================================================================

const SETTINGS_PATCH_PATHS = [
    'atol',
    'rtol',
    'maxIterations',
    'transient',
    'finalTime',
    'elementDegree',
    'elementImmobile',
    'convergenceCriterion',
    'stepsize.initialValue',
    'stepsize.growthFactor',
    'stepsize.cutbackFactor',
    'stepsize.targetNbIterations',
    'stepsize.maxStepsize',
    'stepsize.milestones',
    'stepsize.milestoneTolerance',
    'showProgressBar',
    'logLevel'
] as const;

type SettingsPatchPath = (typeof SETTINGS_PATCH_PATHS)[number];

/** Validate one settings patch value with the same rules as the settings scope. */
function validateSettingsValue(path: SettingsPatchPath, value: unknown): string | undefined {
    switch (path) {
        case 'atol':
        case 'rtol':
            if (isFiniteNumber(value) && value > 0) {
                return undefined;
            }
            return validateValue(value, path, ['t']);
        case 'finalTime':
        case 'stepsize.initialValue':
        case 'stepsize.maxStepsize':
            if (isFiniteNumber(value) && value > 0) {
                return undefined;
            }
            if (path === 'stepsize.maxStepsize') {
                return validateValue(value, path, ['t']);
            }
            return `${path} must be a finite number greater than 0.`;
        case 'maxIterations':
        case 'elementDegree':
        case 'stepsize.targetNbIterations':
            return isPositiveInteger(value) ? undefined : `${path} must be an integer greater than or equal to 1.`;
        case 'transient':
        case 'showProgressBar':
            return typeof value === 'boolean' ? undefined : `${path} must be a boolean.`;
        case 'elementImmobile':
            return value === 'DG' || value === 'CG' || value === 'P' || value === 'P→CG' ? undefined : `${path} must be DG, CG, or P→CG.`;
        case 'convergenceCriterion':
            return value === 'residual' || value === 'incremental' ? undefined : `${path} must be residual or incremental.`;
        case 'logLevel':
            return value === 'INFO' || value === 'DEBUG' ? undefined : `${path} must be INFO or DEBUG.`;
        case 'stepsize.growthFactor':
            return isFiniteNumber(value) && value > 1 ? undefined : `${path} must be a finite number greater than 1.`;
        case 'stepsize.cutbackFactor':
            return isFiniteNumber(value) && value > 0 && value < 1 ? undefined : `${path} must satisfy 0 < value < 1.`;
        case 'stepsize.milestones':
            if (!Array.isArray(value)) {
                return `${path} must be a list of positive times in seconds.`;
            }
            return value.every((entry) => isFiniteNumber(entry) && entry > 0)
                ? undefined
                : `${path} must contain only finite positive times in seconds.`;
        case 'stepsize.milestoneTolerance':
            return isFiniteNumber(value) && value > 0 ? undefined : `${path} must be a finite number greater than 0.`;
        default:
            return `${path} is not a supported FESTIM settings path.`;
    }
}

/** Validate a settings patch or a full settings object. */
function validateSettingsPatch(value: unknown, label: string): string | undefined {
    if (value === undefined) {
        return undefined;
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return `${label} must be an object of settings paths and values.`;
    }
    for (const [path, entry] of Object.entries(value as Record<string, unknown>)) {
        if (path === 'petscOptions') {
            if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
                return 'petscOptions must be an object of PETSc keys and values.';
            }
            continue;
        }
        if (path === 'exportTimeAtol') {
            if (!isFiniteNumber(entry) || entry < 0) {
                return 'exportTimeAtol must be a finite number greater than or equal to 0.';
            }
            continue;
        }
        if (path === 'exportTimeRtol') {
            if (!isFiniteNumber(entry) || entry < 0) {
                return 'exportTimeRtol must be a finite number greater than or equal to 0.';
            }
            continue;
        }
        if (path === 'stepsize') {
            if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
                return 'stepsize must be an object.';
            }
            const record = entry as Record<string, unknown>;
            if (record['initialValue'] === undefined) {
                return 'stepsize.initialValue is required.';
            }
            const stepError = validateStepsize(record, 'stepsize');
            if (stepError) {
                return stepError;
            }
            continue;
        }
        if (!(SETTINGS_PATCH_PATHS as readonly string[]).includes(path)) {
            return `${path} is not a supported FESTIM settings path.`;
        }
        const error = validateSettingsValue(path as SettingsPatchPath, entry);
        if (error) {
            return error;
        }
    }
    return undefined;
}

/** Reject dashboard-owned keys in a caller-supplied settings patch. */
function rawSettingsPatchError(patch: unknown): string | undefined {
    if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
        return undefined;
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'petscOptions')) {
        return 'petscOptions is edited in the dashboard Settings tab, not through AI authoring.';
    }
    return undefined;
}

/** Deep-merge a settings patch over a base settings object. */
function mergeSettings(base: unknown, patch: unknown): Record<string, unknown> {
    const working = clone(asRecord(base));
    for (const [path, value] of Object.entries(asRecord(patch))) {
        const parts = path.split('.');
        let current = working;
        for (const part of parts.slice(0, -1)) {
            const child = current[part];
            if (child === null || typeof child !== 'object' || Array.isArray(child)) {
                current[part] = {};
            }
            current = current[part] as Record<string, unknown>;
        }
        if (value === null) {
            delete current[parts[parts.length - 1]];
        } else {
            current[parts[parts.length - 1]] = clone(value);
        }
    }
    return working;
}

/** Validate a heat/coupled stepsize object. */
function validateStepsize(value: unknown, label: string): string | undefined {
    if (value === undefined) {
        return undefined;
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return `${label} must be a stepsize object.`;
    }
    const record = value as Record<string, unknown>;
    const editable = [
        'initialValue',
        'growthFactor',
        'cutbackFactor',
        'targetNbIterations',
        'maxStepsize',
        'milestones',
        'milestoneTolerance'
    ];
    for (const key of Object.keys(record)) {
        if (!editable.includes(key)) {
            return `${key} is not an editable stepsize field.`;
        }
    }
    if (record['initialValue'] === undefined) {
        return `${label}.initialValue is required.`;
    }
    const mapping: Record<string, SettingsPatchPath> = {
        initialValue: 'stepsize.initialValue',
        growthFactor: 'stepsize.growthFactor',
        cutbackFactor: 'stepsize.cutbackFactor',
        targetNbIterations: 'stepsize.targetNbIterations',
        maxStepsize: 'stepsize.maxStepsize',
        milestones: 'stepsize.milestones',
        milestoneTolerance: 'stepsize.milestoneTolerance'
    };
    for (const [key, path] of Object.entries(mapping)) {
        if (record[key] === undefined) {
            continue;
        }
        const error = validateSettingsValue(path, record[key]);
        if (error) {
            return error;
        }
    }
    return undefined;
}

/** Relative-compatible equality for coupled final times. */
function timesMatch(left: number, right: number): boolean {
    return Math.abs(left - right) <= 1e-9 * Math.max(1, Math.abs(left), Math.abs(right));
}

/** Validate that all present coupled final times agree. */
function coupledFinalTimeError(entry: Record<string, unknown>): string | undefined {
    const values: Array<[string, number]> = [];
    for (const key of ['finalTime', 'heatFinalTime', 'hydrogenFinalTime'] as const) {
        const value = entry[key];
        if (isFiniteNumber(value)) {
            values.push([key, value]);
        }
    }
    for (const [settingsKey, finalKey] of [
        ['heatSettings', 'heatFinalTime'],
        ['hydrogenSettings', 'hydrogenFinalTime']
    ] as const) {
        const settings = asRecord(entry[settingsKey]);
        if (isFiniteNumber(settings['finalTime'])) {
            values.push([`${settingsKey}.finalTime`, settings['finalTime'] as number]);
        }
        void finalKey;
    }
    if (values.length < 2) {
        return undefined;
    }
    const [, reference] = values[0];
    const mismatch = values.find(([, value]) => !timesMatch(reference, value));
    if (mismatch === undefined) {
        return undefined;
    }
    return `Coupled problem final times must match; ${values[0][0]} is ${reference} s and ${mismatch[0]} is ${mismatch[1]} s.`;
}

// ============================================================================
// Sources and initial conditions
// ============================================================================

const SOURCE_EDITABLE = ['name', 'volumeId', 'speciesId', 'value', 'speciesDependentValue', 'implantation', 'checkpoint'] as const;
const INITIAL_CONDITION_EDITABLE = ['name', 'volumeId', 'speciesId', 'value', 'speciesDependentValue', 'checkpoint'] as const;

function validateSourceField(field: string, value: unknown): string | undefined {
    switch (field) {
        case 'name':
            return isNonEmptyString(value) ? undefined : 'Source name must be a non-empty string.';
        case 'volumeId':
        case 'speciesId':
            return isPositiveInteger(value) ? undefined : `${field} must be a positive integer id.`;
        case 'value':
            return validateValue(value, 'Source value', ['x', 't', 'T']);
        case 'speciesDependentValue':
            return validateSpeciesDependentValue(value, 'Source speciesDependentValue', ['x', 't', 'T']);
        case 'implantation': {
            if (value === null || typeof value !== 'object' || Array.isArray(value)) {
                return 'Source implantation must be { phi, rP, sigma }.';
            }
            const record = value as Record<string, unknown>;
            if (!isFiniteNumber(record['phi']) || (record['phi'] as number) <= 0) {
                return 'Source implantation phi must be a finite number greater than 0.';
            }
            if (!isFiniteNumber(record['rP'])) {
                return 'Source implantation rP must be a finite number.';
            }
            if (!isFiniteNumber(record['sigma']) || (record['sigma'] as number) <= 0) {
                return 'Source implantation sigma must be a finite number greater than 0.';
            }
            return undefined;
        }
        case 'checkpoint':
            return validateCheckpoint(value, 'Source', true);
        default:
            return `${field} is not an editable source field.`;
    }
}

function validateSourceEntry(entry: Record<string, unknown>): string | undefined {
    const kind = entry['kind'];
    if (kind !== 'particle' && kind !== 'heat') {
        return 'A source needs a particle or heat kind.';
    }
    for (const field of SOURCE_EDITABLE) {
        if (entry[field] === undefined) {
            continue;
        }
        const error = validateSourceField(field, entry[field]);
        if (error) {
            return error;
        }
    }
    if (entry['checkpoint'] !== undefined) {
        const conflict =
            hasValueContent(entry['value']) ||
            hasValueContent(entry['implantation']) ||
            hasSpeciesDependentValue(entry['speciesDependentValue']);
        if (conflict) {
            return 'A source checkpoint takes precedence over value, implantation, and species-dependent values; clear them before adding a checkpoint.';
        }
    }
    if (kind === 'heat') {
        if (entry['implantation'] !== undefined) {
            return 'Implantation is only valid on particle sources.';
        }
        if (heatSourceDependsOnTemperature(entry['value'])) {
            return 'A heat source must not depend on temperature T.';
        }
    }
    return undefined;
}

function validateInitialConditionField(field: string, value: unknown, kind: unknown): string | undefined {
    switch (field) {
        case 'name':
            return isNonEmptyString(value) ? undefined : 'Initial condition name must be a non-empty string.';
        case 'volumeId':
        case 'speciesId':
            return isPositiveInteger(value) ? undefined : `${field} must be a positive integer id.`;
        case 'value':
            return validateValue(value, 'Initial condition value', kind === 'temperature' ? ['x'] : ['x', 't', 'T']);
        case 'speciesDependentValue':
            return validateSpeciesDependentValue(
                value,
                'Initial condition speciesDependentValue',
                kind === 'temperature' ? ['x'] : ['x', 't', 'T']
            );
        case 'checkpoint':
            return validateCheckpoint(value, 'Initial condition', true);
        default:
            return `${field} is not an editable initial-condition field.`;
    }
}

function validateInitialConditionEntry(entry: Record<string, unknown>): string | undefined {
    const kind = entry['kind'];
    if (kind !== 'concentration' && kind !== 'temperature') {
        return 'An initial condition needs a concentration or temperature kind.';
    }
    for (const field of INITIAL_CONDITION_EDITABLE) {
        if (entry[field] === undefined) {
            continue;
        }
        const error = validateInitialConditionField(field, entry[field], kind);
        if (error) {
            return error;
        }
    }
    if (entry['checkpoint'] !== undefined) {
        const conflict = hasValueContent(entry['value']) || hasSpeciesDependentValue(entry['speciesDependentValue']);
        if (conflict) {
            return 'An initial-condition checkpoint takes precedence over value and species-dependent values; clear them before adding a checkpoint.';
        }
    }
    return undefined;
}

const sourcesAdapter: FestimScopeAdapter = {
    scope: 'sources',
    read: (state) => clone(collectionOf<FestimSource>(state, 'sources')),
    write: (state, slice) => {
        state.sources = clone(slice) as FestimSource[];
    },
    build: (state, input) => {
        const built = buildCollectionActions(state, input, {
            scope: 'sources',
            collection: (next) => collectionOf<FestimSource>(next, 'sources'),
            noun: 'source',
            idKeys: ['sourceId', 'id'],
            payloadKey: 'source',
            editable: SOURCE_EDITABLE,
            allowAdd: true,
            allowRemove: true,
            immutableKindMessage: 'The source kind cannot be changed in an update; remove and add instead.',
            validateUpdate: (current, updates) => validateSourceEntry(mergeUpdates(current, updates)),
            validateAdd: (entry) => validateSourceEntry(entry)
        });
        return { after: built.after, changes: built.changes };
    }
};

const initialConditionsAdapter: FestimScopeAdapter = {
    scope: 'initialConditions',
    read: (state) => clone(collectionOf<FestimInitialCondition>(state, 'initialConditions')),
    write: (state, slice) => {
        state.initialConditions = clone(slice) as FestimInitialCondition[];
    },
    build: (state, input) => {
        const built = buildCollectionActions(state, input, {
            scope: 'initialConditions',
            collection: (next) => collectionOf<FestimInitialCondition>(next, 'initialConditions'),
            noun: 'initial condition',
            idKeys: ['initialConditionId', 'id'],
            payloadKey: 'initialCondition',
            editable: INITIAL_CONDITION_EDITABLE,
            allowAdd: true,
            allowRemove: true,
            immutableKindMessage: 'The initial-condition kind cannot be changed in an update; remove and add instead.',
            validateUpdate: (current, updates) => validateInitialConditionEntry(mergeUpdates(current, updates)),
            validateAdd: (entry) => validateInitialConditionEntry(entry)
        });
        return { after: built.after, changes: built.changes };
    }
};

// ============================================================================
// Temperature
// ============================================================================

const TEMPERATURE_KINDS = ['constant', 'xt', 'conditional', 'expression', 'checkpoint', 'heat-handoff'] as const;
const TEMPERATURE_EDITABLE = [
    'value',
    'expr',
    'args',
    'file',
    'checkpointName',
    'checkpointTimestamp',
    'checkpointBackend',
    'checkpointFamily',
    'checkpointOrder',
    'checkpointMeshId',
    'checkpointSourceFormat',
    'heatProblemId'
] as const;

function validateTemperatureEntry(entry: Record<string, unknown>): string | undefined {
    const kind = entry['kind'];
    if (typeof kind !== 'string' || !(TEMPERATURE_KINDS as readonly string[]).includes(kind)) {
        return 'A temperature needs a constant, xt, conditional, expression, checkpoint, or heat-handoff kind.';
    }
    if (kind === 'constant') {
        if (!isFiniteNumber(entry['value']) || (entry['value'] as number) <= 0) {
            return 'A constant temperature needs a finite value greater than 0 K.';
        }
        return undefined;
    }
    if (kind === 'checkpoint') {
        if (!isNonEmptyString(entry['file'])) {
            return 'A checkpoint temperature needs a .bp or .h5 file.';
        }
        return validateCheckpoint(
            {
                filename: entry['file'] as string,
                ...(entry['checkpointName'] !== undefined ? { name: entry['checkpointName'] as string } : {}),
                ...(entry['checkpointTimestamp'] !== undefined ? { timestamp: entry['checkpointTimestamp'] as number } : {}),
                ...(entry['checkpointBackend'] !== undefined
                    ? { backend: entry['checkpointBackend'] as FestimCheckpointImport['backend'] }
                    : {}),
                ...(entry['checkpointFamily'] !== undefined ? { family: entry['checkpointFamily'] as string } : {}),
                ...(entry['checkpointOrder'] !== undefined ? { order: entry['checkpointOrder'] as number } : {}),
                ...(entry['checkpointMeshId'] !== undefined ? { meshId: entry['checkpointMeshId'] as number } : {})
            },
            'Temperature',
            false
        );
    }
    if (kind === 'heat-handoff') {
        if (entry['heatProblemId'] !== undefined && !isPositiveInteger(entry['heatProblemId'])) {
            return 'heatProblemId must be a positive integer.';
        }
        return undefined;
    }
    if (!isNonEmptyString(entry['expr'])) {
        return 'A temperature expression must be a non-empty callable over x and/or t.';
    }
    if (/\bT\b/.test(entry['expr'] as string)) {
        return 'Temperature callables use x and t only; T is not allowed.';
    }
    const args = entry['args'];
    if (args !== undefined) {
        if (!Array.isArray(args) || !args.every((arg) => typeof arg === 'string')) {
            return 'Temperature args must be a list of x and/or t.';
        }
        if (args.includes('T')) {
            return 'Temperature callables use x and t only; T is not allowed.';
        }
        const unsupported = args.find((arg) => arg !== 'x' && arg !== 't');
        if (unsupported !== undefined) {
            return `Temperature callables use x and t only; '${String(unsupported)}' is not allowed.`;
        }
        if (args.length === 1 && args[0] === 't' && /\bx\b/.test(entry['expr'] as string)) {
            return 'A t-only temperature callable cannot reference x.';
        }
    }
    return undefined;
}

const temperatureAdapter: FestimScopeAdapter = {
    scope: 'temperature',
    read: (state) => clone(collectionOf<FestimTemperatureDefinition>(state, 'temperature')),
    write: (state, slice) => {
        state.temperature = clone(slice) as FestimTemperatureDefinition[];
    },
    build: (state, input) => {
        const built = buildCollectionActions(state, input, {
            scope: 'temperature',
            collection: (next) => collectionOf<FestimTemperatureDefinition>(next, 'temperature'),
            noun: 'temperature definition',
            idKeys: ['temperatureId', 'id'],
            payloadKey: 'temperature',
            editable: TEMPERATURE_EDITABLE,
            allowAdd: true,
            allowRemove: true,
            maxEntries: 1,
            immutableKindMessage: 'The temperature kind cannot be changed in an update; remove and add instead.',
            validateUpdate: (current, updates) => validateTemperatureEntry(mergeUpdates(current, updates)),
            validateAdd: (entry) => validateTemperatureEntry(entry)
        });
        return { after: built.after, changes: built.changes };
    }
};

// ============================================================================
// Heat and coupled problems
// ============================================================================

const HEAT_EDITABLE = ['name', 'transient', 'finalTime', 'handoff', 'settings'] as const;

function validateHeatEntry(entry: Record<string, unknown>): string | undefined {
    if (entry['name'] !== undefined && !isNonEmptyString(entry['name'])) {
        return 'Heat-problem name must be a non-empty string.';
    }
    for (const field of ['transient', 'handoff'] as const) {
        if (entry[field] !== undefined && typeof entry[field] !== 'boolean') {
            return `${field} must be a boolean.`;
        }
    }
    if (entry['finalTime'] !== undefined && (!isFiniteNumber(entry['finalTime']) || (entry['finalTime'] as number) <= 0)) {
        return 'Heat-problem finalTime must be a finite number greater than 0 s.';
    }
    const settingsError = validateSettingsPatch(entry['settings'], 'Heat-problem settings');
    if (settingsError) {
        return settingsError;
    }
    const settings = asRecord(entry['settings']);
    if (settings['elementDegree'] !== undefined && settings['elementDegree'] !== 1) {
        return 'The heat problem is hard-coded to element degree 1.';
    }
    if (entry['transient'] === true && entry['finalTime'] === undefined) {
        return 'A transient heat problem needs finalTime.';
    }
    return undefined;
}

/** Merge a settings patch over the entry's full settings object (or the case settings). */
function mergeSettingsFields(
    current: Record<string, unknown>,
    updates: Record<string, unknown>,
    state: FestimState,
    fields: readonly string[]
): Record<string, unknown> {
    const merged = mergeUpdates(current, updates);
    for (const field of fields) {
        if (!(field in updates)) {
            continue;
        }
        const patch = updates[field];
        if (patch === null || patch === undefined) {
            delete merged[field];
            continue;
        }
        const base = asRecord(current[field]);
        const baseSettings = Object.keys(base).length > 0 ? base : asRecord(state.settings);
        merged[field] = mergeSettings(baseSettings, patch);
    }
    return merged;
}

/** Expand a heat-problem settings patch into the full settings object. */
function normalizeHeatEntry(entry: Record<string, unknown>, state: FestimState): Record<string, unknown> {
    if (entry['settings'] !== undefined && entry['settings'] !== null) {
        entry['settings'] = mergeSettings(state.settings, entry['settings']);
    }
    return entry;
}

const heatProblemAdapter: FestimScopeAdapter = {
    scope: 'heatProblem',
    read: (state) => clone(collectionOf<FestimHeatProblem>(state, 'heatProblem')),
    write: (state, slice) => {
        state.heatProblem = clone(slice) as FestimHeatProblem[];
    },
    build: (state, input) => {
        const actions = readActions(input, 'heatProblem');
        const before = clone(collectionOf<FestimHeatProblem>(state, 'heatProblem')) as unknown as Array<Record<string, unknown>>;
        const working = clone(before);
        for (const action of actions) {
            const verb = action['action'];
            const targetId = readTargetId(action, ['heatProblemId', 'id']);
            if (verb === 'add') {
                if (working.length > 0) {
                    throw new Error('A FESTIM case allows at most one heat problem; update or remove the existing entry instead.');
                }
                const payload = action['heatProblem'];
                if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
                    throw new Error('Each add action needs a heatProblem object.');
                }
                const payloadRecord = payload as Record<string, unknown>;
                const settingsError = rawSettingsPatchError(payloadRecord['settings']);
                if (settingsError) {
                    throw new Error(settingsError);
                }
                const entry = normalizeHeatEntry(
                    { ...clone(payloadRecord), id: nextEntryId(before.map((row) => ({ id: Number(row.id) }))) },
                    state
                );
                const error = validateHeatEntry(entry);
                if (error) {
                    throw new Error(error);
                }
                working.push(entry);
            } else if (verb === 'update') {
                if (!isPositiveInteger(targetId)) {
                    throw new Error('Each update action needs a positive integer heatProblemId.');
                }
                const index = working.findIndex((entry) => Number(entry.id) === targetId);
                if (index < 0) {
                    throw new Error(`Heat problem ${targetId} does not exist.`);
                }
                const updates = action['updates'];
                if (updates === null || typeof updates !== 'object' || Array.isArray(updates)) {
                    throw new Error(`Update for heat problem ${targetId} needs an updates object.`);
                }
                const updateRecord = updates as Record<string, unknown>;
                for (const key of Object.keys(updateRecord)) {
                    if (!(HEAT_EDITABLE as readonly string[]).includes(key)) {
                        throw new Error(`${key} is not an editable heat-problem field.`);
                    }
                }
                const settingsError = rawSettingsPatchError(updateRecord['settings']);
                if (settingsError) {
                    throw new Error(settingsError);
                }
                const merged = mergeSettingsFields(working[index], updateRecord, state, ['settings']);
                const error = validateHeatEntry(merged);
                if (error) {
                    throw new Error(error);
                }
                working[index] = merged;
            } else if (verb === 'remove') {
                if (!isPositiveInteger(targetId)) {
                    throw new Error('Each remove action needs a positive integer heatProblemId.');
                }
                const index = working.findIndex((entry) => Number(entry.id) === targetId);
                if (index < 0) {
                    throw new Error(`Heat problem ${targetId} does not exist.`);
                }
                working.splice(index, 1);
            } else {
                throw new Error('Each action must be update, add, or remove.');
            }
        }
        const changes = diffEntries(before, working, 'heatProblem', defaultEntryLabel);
        if (changes.length === 0) {
            throw new Error('The requested edits would not change the case.');
        }
        return { after: working, changes };
    }
};

const COUPLED_EDITABLE = [
    'name',
    'nonMatchingMeshes',
    'finalTime',
    'heatFinalTime',
    'hydrogenFinalTime',
    'heatStepsize',
    'hydrogenStepsize',
    'heatSettings',
    'hydrogenSettings',
    'steadyHandoff'
] as const;

function validateCoupledEntry(entry: Record<string, unknown>): string | undefined {
    if (entry['name'] !== undefined && !isNonEmptyString(entry['name'])) {
        return 'Coupled-problem name must be a non-empty string.';
    }
    for (const field of ['nonMatchingMeshes', 'steadyHandoff'] as const) {
        if (entry[field] !== undefined && typeof entry[field] !== 'boolean') {
            return `${field} must be a boolean.`;
        }
    }
    for (const field of ['finalTime', 'heatFinalTime', 'hydrogenFinalTime'] as const) {
        if (entry[field] !== undefined && (!isFiniteNumber(entry[field]) || (entry[field] as number) <= 0)) {
            return `${field} must be a finite number greater than 0 s.`;
        }
    }
    for (const field of ['heatSettings', 'hydrogenSettings'] as const) {
        const error = validateSettingsPatch(entry[field], `Coupled-problem ${field}`);
        if (error) {
            return error;
        }
        if (asRecord(entry[field])['transient'] === false) {
            return `Coupled-problem ${field} must stay transient.`;
        }
    }
    for (const field of ['heatStepsize', 'hydrogenStepsize'] as const) {
        const error = validateStepsize(entry[field], `Coupled-problem ${field}`);
        if (error) {
            return error;
        }
    }
    return coupledFinalTimeError(entry);
}

const coupledProblemAdapter: FestimScopeAdapter = {
    scope: 'coupledProblem',
    read: (state) => clone(collectionOf<FestimCoupledProblem>(state, 'coupledProblem')),
    write: (state, slice) => {
        state.coupledProblem = clone(slice) as FestimCoupledProblem[];
    },
    build: (state, input) => {
        const built = buildCollectionActions(state, input, {
            scope: 'coupledProblem',
            collection: (next) => collectionOf<FestimCoupledProblem>(next, 'coupledProblem'),
            noun: 'coupled problem',
            idKeys: ['coupledProblemId', 'id'],
            payloadKey: 'coupledProblem',
            editable: COUPLED_EDITABLE,
            allowAdd: true,
            allowRemove: true,
            maxEntries: 1,
            mergeEntry: (current, updates, state) => {
                for (const field of ['heatSettings', 'hydrogenSettings'] as const) {
                    const error = rawSettingsPatchError(updates[field]);
                    if (error) {
                        throw new Error(error);
                    }
                }
                return mergeSettingsFields(current, updates, state, ['heatSettings', 'hydrogenSettings']);
            },
            normalizeAdd: (entry, state) => {
                for (const field of ['heatSettings', 'hydrogenSettings'] as const) {
                    const error = rawSettingsPatchError(entry[field]);
                    if (error) {
                        throw new Error(error);
                    }
                    if (entry[field] !== undefined && entry[field] !== null) {
                        entry[field] = mergeSettings(state.settings, entry[field]);
                    }
                }
                return entry;
            },
            validateUpdate: (current, updates) =>
                validateCoupledEntry(mergeSettingsFields(current, updates, state, ['heatSettings', 'hydrogenSettings'])),
            validateAdd: (entry) => validateCoupledEntry(entry)
        });
        return { after: built.after, changes: built.changes };
    }
};

// ============================================================================
// Drift terms
// ============================================================================

const DRIFT_KINDS = ['soret', 'electromigration', 'advection', 'stress'] as const;
const DRIFT_EDITABLE = [
    'name',
    'speciesId',
    'subdomainId',
    'qStar',
    'charge',
    'potential',
    'velocity',
    'velocityMagnitude',
    'partialMolarVolume',
    'hydrostaticStress'
] as const;

function validateVelocity(value: unknown): string | undefined {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return 'Advection velocity must be a fem-function field or a callable-t descriptor.';
    }
    const record = value as Record<string, unknown>;
    if (record['kind'] === 'fem-function' || record['kind'] === 'callable-t') {
        const field = value as FestimVelocityField;
        if (field.kind === 'fem-function') {
            return isNonEmptyString(field.filename) ? undefined : 'A fem-function velocity needs a filename.';
        }
        if (!isNonEmptyString(field.expr)) {
            return 'A callable-t velocity needs a non-empty expr.';
        }
        if (field.args !== undefined && !(field.args.length === 1 && field.args[0] === 't')) {
            return 'velocity function can only be a function of time arg t';
        }
        return undefined;
    }
    if (record['kind'] === 'expression') {
        const field = value as FestimVelocityField;
        if (field.args !== undefined && !(field.args.length === 1 && field.args[0] === 'x')) {
            return 'Spatial velocity args must be exactly (x,).';
        }
        if (!Array.isArray(field.components) || field.components.length < 2 || field.components.length > 3) {
            return 'A spatial velocity needs one component per mesh dimension (2 or 3).';
        }
        if (field.components.some((component) => !isNonEmptyString(component))) {
            return 'Spatial velocity components must be non-empty expressions.';
        }
        if (field.components.some((component) => /\bt\b/.test(component))) {
            return 'Spatial velocity expressions are static; use a callable-t velocity for time dependence.';
        }
        return undefined;
    }
    const args = record['args'];
    if (Array.isArray(args) && !(args.length === 1 && args[0] === 't')) {
        return 'velocity function can only be a function of time arg t';
    }
    return validateValue(value, 'Advection velocity', ['t']);
}

function validateDriftField(field: string, value: unknown): string | undefined {
    switch (field) {
        case 'name':
            return isNonEmptyString(value) ? undefined : 'Drift-term name must be a non-empty string.';
        case 'speciesId':
        case 'subdomainId':
            return isPositiveInteger(value) ? undefined : `${field} must be a positive integer id.`;
        case 'qStar':
            return validateValue(value, 'Heat of transport Q*', ['x', 't', 'T']);
        case 'charge':
            return isFiniteNumber(value) ? undefined : 'Charge number z must be a finite number.';
        case 'potential':
            return validateValue(value, 'Electric potential', ['x', 't', 'T']);
        case 'velocity':
            return validateVelocity(value);
        case 'velocityMagnitude':
            return isFiniteNumber(value) && value >= 0
                ? undefined
                : 'velocityMagnitude must be a finite number greater than or equal to 0.';
        case 'partialMolarVolume':
            return validateValue(value, 'Partial molar volume V_H', ['x', 't', 'T']);
        case 'hydrostaticStress':
            return validateValue(value, 'Hydrostatic stress', ['x', 't', 'T']);
        default:
            return `${field} is not an editable drift-term field.`;
    }
}

function validateDriftEntry(entry: Record<string, unknown>): string | undefined {
    const kind = entry['kind'];
    if (typeof kind !== 'string' || !(DRIFT_KINDS as readonly string[]).includes(kind)) {
        return 'A drift term needs a soret, electromigration, advection, or stress kind.';
    }
    for (const field of DRIFT_EDITABLE) {
        if (entry[field] === undefined) {
            continue;
        }
        const error = validateDriftField(field, entry[field]);
        if (error) {
            return error;
        }
    }
    if (kind === 'soret' && entry['qStar'] === undefined) {
        return 'A Soret term needs the heat of transport Q* in eV.';
    }
    if (kind === 'electromigration') {
        if (entry['charge'] === undefined) {
            return 'An electromigration term needs the charge number z.';
        }
        if (entry['potential'] === undefined) {
            return 'An electromigration term needs the electric potential in V.';
        }
    }
    if (kind === 'advection' && entry['velocity'] === undefined) {
        return 'An advection term needs an uploaded fem.Function velocity field or a callable of t.';
    }
    if (kind === 'stress') {
        if (entry['partialMolarVolume'] === undefined) {
            return 'A stress drift term needs the partial molar volume V_H in m3/mol.';
        }
        if (entry['hydrostaticStress'] === undefined) {
            return 'A stress drift term needs the hydrostatic stress sigma_h in Pa.';
        }
    }
    return undefined;
}

const driftTermsAdapter: FestimScopeAdapter = {
    scope: 'driftTerms',
    read: (state) => clone(collectionOf<FestimDriftTerm>(state, 'driftTerms')),
    write: (state, slice) => {
        state.driftTerms = clone(slice) as FestimDriftTerm[];
    },
    build: (state, input) => {
        const built = buildCollectionActions(state, input, {
            scope: 'driftTerms',
            collection: (next) => collectionOf<FestimDriftTerm>(next, 'driftTerms'),
            noun: 'drift term',
            idKeys: ['driftTermId', 'id'],
            payloadKey: 'driftTerm',
            editable: DRIFT_EDITABLE,
            allowAdd: true,
            allowRemove: true,
            immutableKindMessage: 'The drift kind cannot be changed in an update; remove and add instead.',
            validateUpdate: (current, updates) => validateDriftEntry(mergeUpdates(current, updates)),
            validateAdd: (entry) => validateDriftEntry(entry)
        });
        return { after: built.after, changes: built.changes };
    }
};

// ============================================================================
// Interfaces
// ============================================================================

const INTERFACE_EDITABLE = ['name', 'subdomains', 'method', 'penaltyTerm', 'mode', 'kPlus', 'kMinus', 'reactants', 'products'] as const;

function validateInterfaceEntry(entry: Record<string, unknown>, state: FestimState): string | undefined {
    if (entry['name'] !== undefined && !isNonEmptyString(entry['name'])) {
        return 'Interface name must be a non-empty string.';
    }
    const subdomains = entry['subdomains'];
    if (!Array.isArray(subdomains) || subdomains.length !== 2 || !subdomains.every((id) => isPositiveInteger(id))) {
        return 'An interface couples exactly two distinct volume subdomain ids.';
    }
    if (subdomains[0] === subdomains[1]) {
        return 'An interface couples two distinct subdomains.';
    }
    for (const id of subdomains) {
        if (volumeSubdomain(state, id as number) === undefined) {
            return `Interface subdomain ${String(id)} is not a defined volume subdomain.`;
        }
    }
    const mode = entry['mode'] ?? 'lte';
    if (mode !== 'lte' && mode !== 'reaction') {
        return 'Interface mode must be lte or reaction.';
    }
    if (entry['penaltyTerm'] !== undefined && (!isFiniteNumber(entry['penaltyTerm']) || (entry['penaltyTerm'] as number) <= 0)) {
        return 'The interface penalty term must be a finite number greater than 0.';
    }
    if (mode === 'lte') {
        if (entry['method'] !== undefined && entry['method'] !== 'penalty' && entry['method'] !== 'nitsche') {
            return 'Interface method must be penalty or nitsche.';
        }
        return undefined;
    }
    if (!isFiniteNumber(entry['kPlus']) || !isFiniteNumber(entry['kMinus'])) {
        return 'An interface reaction needs kPlus and kMinus.';
    }
    if ((entry['kPlus'] as number) < 0 || (entry['kMinus'] as number) < 0) {
        return 'Interface reaction rates must be non-negative.';
    }
    if (!Array.isArray(entry['reactants']) || entry['reactants'].length === 0 || !entry['reactants'].every((id) => isPositiveInteger(id))) {
        return 'An interface reaction needs at least one reactant species id.';
    }
    for (const field of ['reactants', 'products'] as const) {
        const ids = entry[field];
        if (ids === undefined) {
            continue;
        }
        if (!Array.isArray(ids) || !ids.every((id) => isPositiveInteger(id))) {
            return `${field} must be positive integer species ids.`;
        }
        const unknown = (ids as number[]).find((id) => !speciesExists(state, id));
        if (unknown !== undefined) {
            return `Interface ${field} references unknown species ${unknown}.`;
        }
    }
    return undefined;
}

const interfacesAdapter: FestimScopeAdapter = {
    scope: 'interfaces',
    read: (state) => clone(collectionOf<FestimInterface>(state, 'interfaces')),
    write: (state, slice) => {
        state.interfaces = clone(slice) as FestimInterface[];
    },
    build: (state, input) => {
        const built = buildCollectionActions(state, input, {
            scope: 'interfaces',
            collection: (next) => collectionOf<FestimInterface>(next, 'interfaces'),
            noun: 'interface',
            idKeys: ['interfaceId', 'id'],
            payloadKey: 'interface',
            editable: INTERFACE_EDITABLE,
            allowAdd: true,
            allowRemove: true,
            nextId: (next, entries) => nextFacetId({ ...next, interfaces: entries as FestimInterface[] }),
            validateUpdate: (current, updates) => validateInterfaceEntry(mergeUpdates(current, updates), state),
            validateAdd: (entry) => validateInterfaceEntry(entry, state)
        });
        return { after: built.after, changes: built.changes };
    }
};

// ============================================================================
// Manifolds
// ============================================================================

/** Manifold slice: the dim-set subdomain entries plus each species' volume restriction. */
interface FestimManifoldSlice {
    entries: FestimSubdomain[];
    restrictions: Record<string, number[]>;
}

const MANIFOLD_EDITABLE = ['name', 'dim', 'placement', 'materialId', 'speciesIds'] as const;

function readManifoldSlice(state: FestimState): FestimManifoldSlice {
    const entries = (state.subdomains ?? []).filter((entry) => entry.dim !== undefined).map((entry) => clone(entry));
    const restrictions: Record<string, number[]> = {};
    for (const species of state.species ?? []) {
        restrictions[String(species.id)] = clone(species.subdomains ?? []);
    }
    return { entries, restrictions };
}

function writeManifoldSlice(state: FestimState, slice: unknown): void {
    const next = asRecord(slice) as unknown as FestimManifoldSlice;
    const entries = Array.isArray(next.entries) ? next.entries : [];
    const kept = (state.subdomains ?? []).filter((entry) => entry.dim === undefined);
    state.subdomains = [...kept.map((entry) => clone(entry)), ...entries.map((entry) => clone(entry))];
    const restrictions = asRecord(next.restrictions);
    for (const species of state.species ?? []) {
        const ids = restrictions[String(species.id)];
        if (Array.isArray(ids)) {
            species.subdomains = clone(ids as number[]);
        }
    }
}

function validateManifoldUpdate(
    current: Record<string, unknown>,
    updates: Record<string, unknown>,
    state: FestimState
): string | undefined {
    if ('id' in updates || 'kind' in updates) {
        return 'A manifold id and kind cannot be changed; edit name, dim, placement, material, or species restrictions.';
    }
    for (const key of Object.keys(updates)) {
        if (!(MANIFOLD_EDITABLE as readonly string[]).includes(key)) {
            return `${key} is not an editable manifold field.`;
        }
    }
    const merged = mergeUpdates(current, updates);
    const meshDim = meshDimensionOf(state);
    if (merged['dim'] !== undefined) {
        const dim = merged['dim'];
        if (!Number.isInteger(dim) || (dim as number) < 0) {
            return 'Manifold dim must be a non-negative integer.';
        }
        const codim = meshDim - (dim as number);
        const allowed = current['kind'] === 'volume' ? [0, 1] : [1, 2];
        if (!allowed.includes(codim)) {
            return `dim=${String(dim)} is not a supported codimension on this ${meshDim}-D mesh.`;
        }
    }
    if (merged['placement'] !== undefined && merged['placement'] !== 'interior' && merged['placement'] !== 'exterior') {
        return 'Manifold placement must be interior or exterior.';
    }
    if (merged['materialId'] !== undefined) {
        if (current['kind'] !== 'volume') {
            return 'Material binding applies to volume manifolds only.';
        }
        if (!isPositiveInteger(merged['materialId']) || !materialExists(state, merged['materialId'] as number)) {
            return `materialId ${String(merged['materialId'])} is not a defined material.`;
        }
    }
    if (merged['speciesIds'] !== undefined) {
        if (current['kind'] !== 'volume') {
            return 'Species restrictions apply to volume manifolds only.';
        }
        const ids = merged['speciesIds'];
        if (!Array.isArray(ids) || !ids.every((id) => isPositiveInteger(id))) {
            return 'speciesIds must be positive integer species ids.';
        }
        const unknown = (ids as number[]).find((id) => !speciesExists(state, id));
        if (unknown !== undefined) {
            return `speciesIds references unknown species ${unknown}.`;
        }
    }
    if (merged['name'] !== undefined && !isNonEmptyString(merged['name'])) {
        return 'Manifold name must be a non-empty string.';
    }
    return undefined;
}

const manifoldsAdapter: FestimScopeAdapter = {
    scope: 'manifolds',
    read: (state) => clone(readManifoldSlice(state)),
    write: (state, slice) => writeManifoldSlice(state, slice),
    build: (state, input) => {
        const actions = readActions(input, 'manifolds');
        const beforeSlice = readManifoldSlice(state);
        const working = clone(beforeSlice);
        const entries = working.entries as unknown as Array<Record<string, unknown>>;
        const restrictions = working.restrictions;

        for (const action of actions) {
            const verb = action['action'];
            if (verb === 'add') {
                throw new Error('Manifolds are created in the Manifolds tab; this scope edits existing dim-set subdomains only.');
            }
            const targetId = readTargetId(action, ['manifoldId', 'subdomainId', 'id']);
            const index = entries.findIndex((entry) => Number(entry.id) === targetId);
            if (!isPositiveInteger(targetId)) {
                throw new Error('Each manifold action needs a positive integer manifoldId.');
            }
            if (index < 0) {
                throw new Error(`Manifold ${targetId} does not exist; only subdomains with dim are manifold entries.`);
            }
            if (verb === 'update') {
                const updates = action['updates'];
                if (updates === null || typeof updates !== 'object' || Array.isArray(updates)) {
                    throw new Error(`Update for manifold ${targetId} needs an updates object.`);
                }
                const updateRecord = updates as Record<string, unknown>;
                const error = validateManifoldUpdate(entries[index], updateRecord, state);
                if (error) {
                    throw new Error(error);
                }
                const speciesIds = updateRecord['speciesIds'];
                const { speciesIds: _removed, ...entryUpdates } = updateRecord;
                entries[index] = mergeUpdates(entries[index], entryUpdates);
                if (speciesIds !== undefined) {
                    for (const species of state.species ?? []) {
                        const key = String(species.id);
                        const currentIds = new Set(restrictions[key] ?? []);
                        if (speciesIds === null) {
                            currentIds.delete(targetId);
                        } else if ((speciesIds as number[]).includes(species.id)) {
                            currentIds.add(targetId);
                        } else {
                            currentIds.delete(targetId);
                        }
                        restrictions[key] = [...currentIds].sort((left, right) => left - right);
                    }
                }
            } else if (verb === 'remove') {
                entries.splice(index, 1);
                for (const key of Object.keys(restrictions)) {
                    restrictions[key] = (restrictions[key] ?? []).filter((id) => id !== targetId);
                }
            } else {
                throw new Error('Each action must be update or remove; this scope never adds subdomains.');
            }
        }

        const changes: NukeChange[] = [];
        const beforeEntries = beforeSlice.entries as unknown as Array<Record<string, unknown>>;
        for (const entry of entries) {
            const previous = beforeEntries.find((candidate) => Number(candidate.id) === Number(entry.id));
            if (previous === undefined) {
                changes.push({
                    path: `subdomains.${Number(entry.id)}`,
                    label: `Add manifold ${String(entry.name ?? entry.id)}`,
                    kind: 'add',
                    after: clone(entry)
                });
            } else if (!valuesEqual(previous, entry)) {
                changes.push({
                    path: `subdomains.${Number(entry.id)}`,
                    label: `Update manifold ${String(entry.name ?? entry.id)}`,
                    kind: 'update',
                    before: clone(previous),
                    after: clone(entry)
                });
            }
        }
        for (const previous of beforeEntries) {
            if (!entries.some((entry) => Number(entry.id) === Number(previous.id))) {
                changes.push({
                    path: `subdomains.${Number(previous.id)}`,
                    label: `Remove manifold ${String(previous.name ?? previous.id)}`,
                    kind: 'remove',
                    before: clone(previous)
                });
            }
        }
        for (const species of state.species ?? []) {
            const key = String(species.id);
            const previous = beforeSlice.restrictions[key] ?? [];
            const next = restrictions[key] ?? [];
            if (!valuesEqual(previous, next)) {
                changes.push({
                    path: `species.${species.id}.subdomains`,
                    label: `Update species ${species.name} manifold restriction`,
                    kind: 'update',
                    before: clone(previous),
                    after: clone(next)
                });
            }
        }
        if (changes.length === 0) {
            throw new Error('The requested edits would not change the case.');
        }
        return { after: working, changes };
    }
};

// ============================================================================
// Exports
// ============================================================================

const EXPORT_KINDS = [
    'TotalVolume',
    'AverageVolume',
    'MaximumVolume',
    'MinimumVolume',
    'TotalSurface',
    'AverageSurface',
    'MaximumSurface',
    'MinimumSurface',
    'SurfaceFlux',
    'CustomQuantity',
    'SpeciesExport',
    'TemperatureExport',
    'CustomFieldExport',
    'ReactionRateExport',
    'Profile1D',
    'GasPressure'
] as const;

const DERIVED_EXPORT_KIND_SET: ReadonlySet<string> = new Set([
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
]);

const FIELD_EXPORT_KIND_SET: ReadonlySet<string> = new Set([
    'SpeciesExport',
    'TemperatureExport',
    'CustomFieldExport',
    'ReactionRateExport',
    'Profile1D'
]);

const FIELD_FORMATS: readonly string[] = ['vtx', 'vtkhdf', 'xdmf', 'checkpoint'];

const EXPORT_EDITABLE = [
    'name',
    'filename',
    'speciesId',
    'speciesIds',
    'subdomainId',
    'volumeId',
    'surfaceId',
    'reactionId',
    'direction',
    'expression',
    'customArgs',
    'format',
    'times',
    'title'
] as const;

function canonicalExportKind(kind: unknown): string | undefined {
    if (typeof kind !== 'string') {
        return undefined;
    }
    const normalized = kind.toLowerCase().replace(/[-_\s]/g, '');
    return EXPORT_KINDS.find((candidate) => candidate.toLowerCase().replace(/[-_\s]/g, '') === normalized);
}

function validateExportEntry(entry: Record<string, unknown>, state: FestimState): string | undefined {
    const kind = canonicalExportKind(entry['kind']);
    if (kind === undefined || kind === 'GasPressure') {
        return 'Use a supported export class: a volume/surface quantity, CustomQuantity, SpeciesExport, TemperatureExport, CustomFieldExport, ReactionRateExport, or Profile1D.';
    }
    if (entry['name'] !== undefined && !isNonEmptyString(entry['name'])) {
        return 'Export name must be a non-empty string.';
    }
    if (entry['filename'] !== undefined) {
        if (!isNonEmptyString(entry['filename'])) {
            return 'Export filename must be a non-empty string.';
        }
        if (DERIVED_EXPORT_KIND_SET.has(kind)) {
            const lower = (entry['filename'] as string).trim().toLowerCase();
            if (!lower.endsWith('.csv') && !lower.endsWith('.txt')) {
                return 'Derived exports write CSV/TXT series; the filename must end in .csv or .txt.';
            }
        }
    }
    if (entry['times'] !== undefined) {
        const times = entry['times'];
        if (!Array.isArray(times) || !times.every((time) => isFiniteNumber(time) && time > 0)) {
            return 'Export times must be finite positive numbers in seconds (empty means every step).';
        }
    }
    if (entry['format'] !== undefined) {
        if (!FIELD_EXPORT_KIND_SET.has(kind)) {
            return 'Field format applies to SpeciesExport, TemperatureExport, CustomFieldExport, ReactionRateExport, and Profile1D only.';
        }
        if (typeof entry['format'] !== 'string' || !FIELD_FORMATS.includes(entry['format'].toLowerCase())) {
            return 'Export format must be vtx, vtkhdf, xdmf, or checkpoint.';
        }
    }
    if (entry['speciesId'] !== undefined) {
        if (!isPositiveInteger(entry['speciesId']) || !speciesExists(state, entry['speciesId'])) {
            return `Export speciesId ${String(entry['speciesId'])} is not a defined species.`;
        }
    }
    if (entry['speciesIds'] !== undefined) {
        const ids = entry['speciesIds'];
        if (!Array.isArray(ids) || !ids.every((id) => isPositiveInteger(id) && speciesExists(state, id))) {
            return 'Export speciesIds must be defined positive integer species ids.';
        }
    }
    if (entry['volumeId'] !== undefined && volumeSubdomain(state, entry['volumeId'] as number) === undefined) {
        return `Export volumeId ${String(entry['volumeId'])} is not a defined volume subdomain.`;
    }
    if (entry['surfaceId'] !== undefined) {
        const surface = (state.subdomains ?? []).some((candidate) => candidate.kind === 'surface' && candidate.id === entry['surfaceId']);
        if (!surface) {
            return `Export surfaceId ${String(entry['surfaceId'])} is not a defined surface subdomain.`;
        }
    }
    if (entry['subdomainId'] !== undefined) {
        const known = (state.subdomains ?? []).some((candidate) => candidate.id === entry['subdomainId']);
        if (!known) {
            return `Export subdomainId ${String(entry['subdomainId'])} is not a defined subdomain.`;
        }
    }
    if (entry['reactionId'] !== undefined && (!isPositiveInteger(entry['reactionId']) || !reactionExists(state, entry['reactionId']))) {
        return `Export reactionId ${String(entry['reactionId'])} is not a defined reaction.`;
    }
    if (
        entry['direction'] !== undefined &&
        entry['direction'] !== 'both' &&
        entry['direction'] !== 'forward' &&
        entry['direction'] !== 'backward'
    ) {
        return 'Reaction-rate direction must be both, forward, or backward.';
    }
    if (entry['expression'] !== undefined && !isNonEmptyString(entry['expression'])) {
        return 'Export expression must be a non-empty string.';
    }
    if (entry['customArgs'] !== undefined) {
        if (!Array.isArray(entry['customArgs']) || !entry['customArgs'].every((arg) => isNonEmptyString(arg))) {
            return 'Export customArgs must be a list of non-empty argument names.';
        }
    }
    if (entry['title'] !== undefined && !isNonEmptyString(entry['title'])) {
        return 'Export title must be a non-empty string.';
    }
    return undefined;
}

const exportsAdapter: FestimScopeAdapter = {
    scope: 'exports',
    read: (state) => clone(collectionOf<FestimExport>(state, 'exports')),
    write: (state, slice) => {
        state.exports = clone(slice) as FestimExport[];
    },
    build: (state, input) => {
        const built = buildCollectionActions(state, input, {
            scope: 'exports',
            collection: (next) => collectionOf<FestimExport>(next, 'exports'),
            noun: 'export',
            idKeys: ['exportId', 'id'],
            payloadKey: 'export',
            editable: EXPORT_EDITABLE,
            allowAdd: true,
            allowRemove: true,
            immutableKindMessage: 'The export class cannot be changed in an update; remove and add instead.',
            mergeEntry: (current, updates) => normalizeExportEntry(mergeUpdates(current, updates)),
            normalizeAdd: (entry) => normalizeExportEntry(entry),
            validateUpdate: (current, updates) => validateExportEntry(mergeUpdates(current, updates), state),
            validateAdd: (entry) => validateExportEntry(entry, state)
        });
        return { after: built.after, changes: built.changes };
    }
};

/** Canonicalize an export class and sort/dedupe its times. */
function normalizeExportEntry(entry: Record<string, unknown>): Record<string, unknown> {
    if (Array.isArray(entry['times'])) {
        entry['times'] = normalizeFestimExportTimes(entry['times'] as number[]);
    }
    const kind = canonicalExportKind(entry['kind']);
    if (kind !== undefined) {
        entry['kind'] = kind;
    }
    return entry;
}

// ============================================================================
// Registry
// ============================================================================

const ADAPTERS: ReadonlyMap<FestimChangeScope, FestimScopeAdapter> = new Map(
    [
        sourcesAdapter,
        initialConditionsAdapter,
        temperatureAdapter,
        heatProblemAdapter,
        coupledProblemAdapter,
        driftTermsAdapter,
        interfacesAdapter,
        manifoldsAdapter,
        exportsAdapter
    ].map((adapter) => [adapter.scope, adapter])
);

/** Resolve the adapter for a scope, or `undefined` for the original six scopes. */
export function festimScopeAdapter(scope: FestimChangeScope): FestimScopeAdapter | undefined {
    return ADAPTERS.get(scope);
}

/** Read any adapter-owned scope slice. */
export function readFestimScopeSlice(state: FestimState, scope: FestimChangeScope): unknown {
    return festimScopeAdapter(scope)?.read(state);
}

/** Write any adapter-owned scope slice into a state copy. */
export function writeFestimScopeSlice(state: FestimState, scope: FestimChangeScope, slice: unknown): void {
    festimScopeAdapter(scope)?.write(state, slice);
}

/**
 * Build one adapter-owned preview.
 *
 * @throws Error with a user-facing message when the input is invalid or a no-op.
 */
export function buildFestimScopePreview(
    state: FestimState,
    scope: FestimChangeScope,
    input: unknown
): { changes: NukeChange[]; after: unknown; summary?: string } {
    const adapter = festimScopeAdapter(scope);
    if (adapter === undefined) {
        throw new Error(`${scopeLabel(scope)} is edited through its own preview capability.`);
    }
    return adapter.build(state, input);
}
