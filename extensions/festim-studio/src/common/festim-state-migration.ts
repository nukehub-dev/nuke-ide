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
 * Schema migration support for `.nuke-festim` project files.
 *
 * Project files carry a schema `version`. When the state schema evolves, add a
 * migration step to {@link MIGRATIONS} keyed by the version it upgrades FROM and
 * bump `FESTIM_STATE_SCHEMA_VERSION`. Loading runs the steps in sequence until
 * the file reaches the current version, so any older file can chain forward.
 *
 * @module festim-studio/common
 */

import { FESTIM_STATE_SCHEMA_VERSION, FestimProjectFile, normalizeFestimRunConfig } from './festim-state-schema';
import type { FestimState } from './festim-state-schema';

/** A single migration step: upgrades a project file from one schema version to the next. */
export type FestimProjectMigrationStep = (project: FestimProjectFile) => FestimProjectFile;

/**
 * Ordered migration steps keyed by the version they upgrade FROM.
 * Each step must return the project file stamped with the NEXT version.
 */
export const MIGRATIONS: Record<string, FestimProjectMigrationStep> = {};

/** Result of {@link migrateProjectFile}. */
export interface FestimProjectMigrationResult {
    /** The project file at the current schema version. */
    project: FestimProjectFile;
    /** The original version, when a migration was applied. */
    migratedFrom?: string;
    /** Non-fatal normalization notes (retired fields that were converted or dropped). */
    warnings?: string[];
}

/**
 * Migrate a loaded project file to the current schema version.
 *
 * @param project - Project file as parsed from disk.
 * @returns The migrated project and the original version if a migration ran.
 * @throws Error when the file's version has no migration path (too old or newer than this build).
 */
export function migrateProjectFile(project: FestimProjectFile): FestimProjectMigrationResult {
    if (project.version === FESTIM_STATE_SCHEMA_VERSION) {
        return normalizeProjectFile(project);
    }

    const from = project.version;
    let current = project;
    let guard = 0;

    while (current.version !== FESTIM_STATE_SCHEMA_VERSION) {
        const step = MIGRATIONS[current.version];
        if (!step) {
            throw new Error(
                `Unsupported .nuke-festim schema version '${current.version}' (this build supports up to ${FESTIM_STATE_SCHEMA_VERSION})`
            );
        }
        current = step(current);
        if (++guard > 20) {
            throw new Error('Project schema migration did not converge (migration loop detected)');
        }
    }

    return { ...normalizeProjectFile(current), migratedFrom: from };
}

/**
 * Canonicalize representation that is not tied to a schema version bump:
 * missing sections are filled with empty defaults so old projects open
 * unchanged and keep round-tripping.
 *
 * @param project - Parsed project file.
 * @returns Normalized project and non-fatal migration warnings.
 */
export function normalizeProjectFile(project: FestimProjectFile): FestimProjectMigrationResult {
    const state = project.state ?? ({} as FestimState);
    const normalized: FestimState = {
        ...state,
        metadata: state.metadata ?? ({ version: FESTIM_STATE_SCHEMA_VERSION } as FestimState['metadata']),
        mesh: state.mesh ?? [],
        subdomains: state.subdomains ?? [],
        materials: state.materials ?? [],
        species: state.species ?? [],
        reactions: state.reactions ?? [],
        sources: state.sources ?? [],
        initialConditions: state.initialConditions ?? [],
        boundaryConditions: state.boundaryConditions ?? [],
        temperature: state.temperature ?? [],
        settings: state.settings ?? ({ transient: false } as FestimState['settings']),
        run: normalizeFestimRunConfig(state.run),
        runHistory: state.runHistory,
        exports: state.exports ?? [],
        enclosures: state.enclosures ?? [],
        interfaces: state.interfaces ?? [],
        driftTerms: state.driftTerms ?? [],
        advectionTerms: state.advectionTerms ?? [],
        regionLinks: state.regionLinks ?? [],
        heatProblem: state.heatProblem ?? [],
        coupledProblem: state.coupledProblem ?? []
    };
    return { project: { ...project, state: normalized } };
}
