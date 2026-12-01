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
 * Pure checkpoint-restart state builder for the Results tab.
 *
 * A restart clones the current case into a new unsaved project, replaces every
 * concentration initial condition with a `read_function_from_file` import per
 * species (one entry per authored volume when the case defines volumes), and
 * keeps materials, boundary conditions, sources, temperature, exports,
 * enclosures, interfaces, and drift terms untouched. The imported checkpoint
 * reuses the shared {@link FestimCheckpointImport} shape: the filename picks
 * the backend (`.bp` -> adios2, `.h5` -> h5py), the stored name defaults to the
 * species name, the timestamp is confirmed by the user, and the current case
 * mesh is the import target. The new case starts transient at the given final
 * time, keeps or resets the stepsize controller, and clears the recorded run
 * history so the original project's comparison data never leaks into it.
 *
 * The helper never mutates its input and never runs a solver.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import type { FestimCheckpointImport, FestimInitialCondition, FestimState } from '../../../../common/festim-state-schema';
import {
    FESTIM_VIZ_FORMATS,
    createDefaultFestimSettings,
    inferCheckpointBackend,
    volumeSubdomainIds
} from '../../../../common/festim-state-schema';

/** Input for {@link buildCheckpointRestartState}. */
export interface FestimCheckpointRestartOptions {
    /** Checkpoint file and stored function metadata confirmed in the dialog. */
    checkpoint: FestimCheckpointImport;
    /** New absolute end time (s) for the restarted transient run. */
    finalTime: number;
    /** Keep the current adaptive stepsize controller instead of resetting it to defaults. */
    keepStepsize: boolean;
    /** Name for the new unsaved case; defaults to `<project>-restart-<timestamp>`. */
    caseName?: string;
}

/** Result of a restart build: errors block, warnings stay visible, state is the new case. */
export interface FestimCheckpointRestartResult {
    /** Validation errors; `state` is undefined when any are present. */
    errors: string[];
    /** Non-blocking notes (missing mesh/volumes, duration semantics). */
    warnings: string[];
    /** The cloned restart case, present only when validation passes. */
    state?: FestimState;
}

/** Clone a value so the source state stays untouched. */
function cloneState<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
}

/** Compact timestamp text for the default case name (`3600`, not `3600.0`). */
function compactTimestamp(timestamp: number): string {
    if (!Number.isFinite(timestamp)) {
        return '0';
    }
    return String(Number(timestamp.toPrecision(12)));
}

/** Default name for a restarted case: `<project>-restart-<timestamp>`. */
export function defaultCheckpointRestartCaseName(state: FestimState, timestamp: number): string {
    const project = state.metadata.name?.trim();
    return `${project !== undefined && project.length > 0 ? project : 'case'}-restart-${compactTimestamp(timestamp)}`;
}

/** Default stored function name: the first species name, otherwise `f`. */
export function defaultCheckpointRestartFunctionName(state: FestimState): string {
    const speciesName = state.species[0]?.name?.trim();
    return speciesName !== undefined && speciesName.length > 0 ? speciesName : 'f';
}

/** Whether a run artifact filename is a checkpoint the restart dialog can preselect (`.bp`/`.h5`). */
export function isCheckpointRestartArtifact(filename: string): boolean {
    const lower = filename.trim().toLowerCase();
    return lower.endsWith('.bp') || lower.endsWith('.h5');
}

/** Default new end time: the current final time when set, otherwise one second past the checkpoint. */
export function defaultCheckpointRestartFinalTime(state: FestimState, timestamp: number): number {
    const current = state.settings.finalTime;
    if (typeof current === 'number' && Number.isFinite(current) && current > 0) {
        return current;
    }
    return Math.max(timestamp + 1, 1);
}

/**
 * Validate restart options against a case. Returns human-readable errors;
 * warnings are produced by the builder because they depend on the cloned case.
 */
export function validateCheckpointRestartOptions(state: FestimState, options: FestimCheckpointRestartOptions): string[] {
    const errors: string[] = [];
    const checkpoint = options.checkpoint;
    const filename = typeof checkpoint?.filename === 'string' ? checkpoint.filename.trim() : '';
    if (filename.length === 0) {
        errors.push('Pick a checkpoint file (.bp or .h5).');
    } else {
        const lower = filename.toLowerCase();
        const extension = lower.endsWith('.bp') || lower.endsWith('.h5');
        const visualisation = [...FESTIM_VIZ_FORMATS].some((format) => lower.endsWith(`.${format}`));
        if (visualisation) {
            errors.push(
                'Visualisation formats store mesh-node values, not a dofmap, and cannot be read back. Use a checkpoint export (.bp/.h5).'
            );
        } else if (!extension) {
            errors.push('Use a .bp (adios2) or .h5 (h5py) checkpoint file.');
        }
    }
    const inferred = inferCheckpointBackend(filename);
    if (checkpoint?.backend !== undefined && checkpoint.backend !== 'adios2' && checkpoint.backend !== 'h5py') {
        errors.push(`Checkpoint backend '${checkpoint.backend}' is not adios2 or h5py.`);
    } else if (checkpoint?.backend !== undefined && inferred !== undefined && checkpoint.backend !== inferred) {
        errors.push(`Backend ${checkpoint.backend} does not match the filename; use ${inferred}.`);
    }
    const timestamp = checkpoint?.timestamp ?? 0;
    if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp < 0) {
        errors.push('Timestamp must be a finite number of seconds (>= 0).');
    }
    if (typeof options.finalTime !== 'number' || !Number.isFinite(options.finalTime) || options.finalTime <= 0) {
        errors.push('New end time must be a finite number of seconds (> 0).');
    }
    const overrideName = typeof checkpoint?.name === 'string' ? checkpoint.name.trim() : '';
    if (state.species.length === 0) {
        errors.push('Add at least one species before restarting from a checkpoint.');
    } else if (overrideName.length === 0) {
        const unnamed = state.species.filter((species) => typeof species.name !== 'string' || species.name.trim().length === 0);
        if (unnamed.length > 0) {
            errors.push(
                'Every species needs a name (or set the stored function name explicitly) so the checkpoint import can be read back.'
            );
        }
    }
    const caseName = (options.caseName ?? defaultCheckpointRestartCaseName(state, timestamp)).trim();
    if (caseName.length === 0) {
        errors.push('Enter a name for the new case.');
    }
    return errors;
}

/**
 * Build a new unsaved restart case from a checkpoint. The input state and its
 * nested objects are never mutated. Errors return no state; warnings describe
 * non-blocking conditions for the caller to surface.
 */
export function buildCheckpointRestartState(state: FestimState, options: FestimCheckpointRestartOptions): FestimCheckpointRestartResult {
    const errors = validateCheckpointRestartOptions(state, options);
    if (errors.length > 0) {
        return { errors, warnings: [] };
    }
    const warnings: string[] = [];
    const timestamp = options.checkpoint.timestamp ?? 0;
    const checkpointName = typeof options.checkpoint.name === 'string' ? options.checkpoint.name.trim() : '';
    const inferredBackend = inferCheckpointBackend(options.checkpoint.filename);
    const backend = options.checkpoint.backend ?? inferredBackend ?? 'adios2';
    const next = cloneState(state);
    const now = new Date().toISOString();
    const caseName = (options.caseName ?? defaultCheckpointRestartCaseName(state, timestamp)).trim();

    next.metadata = {
        ...next.metadata,
        name: caseName,
        created: now,
        modified: now
    };

    const meshId = next.mesh[0]?.id;
    if (meshId === undefined) {
        warnings.push('The case has no mesh; the checkpoint is read into its own stored mesh. Add the matching mesh before running.');
    }
    const baseCheckpoint: FestimCheckpointImport = {
        ...options.checkpoint,
        filename: options.checkpoint.filename.trim(),
        timestamp,
        backend
    };
    if (meshId !== undefined) {
        baseCheckpoint.meshId = meshId;
    } else if (options.checkpoint.meshId === undefined) {
        delete baseCheckpoint.meshId;
    }

    // Keep temperature and any non-concentration initial conditions; replace
    // every concentration IC with the imported checkpoint field.
    const keptInitialConditions = (next.initialConditions ?? []).filter((entry) => entry.kind !== 'concentration');
    next.initialConditions = keptInitialConditions;
    let nextInitialConditionId =
        next.initialConditions.reduce((maximum, entry) => Math.max(maximum, Number.isInteger(entry.id) ? entry.id : 0), 0) + 1;

    const volumeIds = volumeSubdomainIds(next);
    if (volumeIds.length === 0) {
        warnings.push('The case has no volume subdomains; each species imports the checkpoint globally (volume=None).');
    }
    for (const species of next.species) {
        const requestedVolumes = (species.subdomains ?? []).filter((id) => volumeIds.includes(id));
        if ((species.subdomains ?? []).length > 0 && requestedVolumes.length === 0 && volumeIds.length > 0) {
            warnings.push(
                `Species ${species.name} restricts itself to volume ids that are not defined; the restart imports all volumes instead.`
            );
        }
        const targets: Array<number | undefined> =
            volumeIds.length === 0
                ? [undefined]
                : requestedVolumes.length > 0
                  ? [...new Set(requestedVolumes)].sort((left, right) => left - right)
                  : volumeIds;
        for (const volumeId of targets) {
            const checkpoint: FestimCheckpointImport = {
                ...baseCheckpoint,
                name: checkpointName.length > 0 ? checkpointName : species.name
            };
            const entry: FestimInitialCondition = {
                id: nextInitialConditionId,
                kind: 'concentration',
                volumeId,
                speciesId: species.id,
                checkpoint
            };
            next.initialConditions.push(entry);
            nextInitialConditionId += 1;
        }
    }

    const defaultStepsize = createDefaultFestimSettings().stepsize;
    next.settings = {
        ...next.settings,
        transient: true,
        finalTime: options.finalTime,
        stepsize: options.keepStepsize ? (next.settings.stepsize ?? defaultStepsize) : defaultStepsize
    };
    next.runHistory = [];

    if (timestamp > 0 && options.finalTime <= timestamp) {
        warnings.push(
            'The new end time is not later than the checkpoint timestamp. FESTIM starts the new run at t = 0 from the imported state, so this value is the duration integrated from the checkpoint.'
        );
    }
    return { errors: [], warnings, state: next };
}
