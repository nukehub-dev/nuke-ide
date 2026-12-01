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
 * Pure construction and guarding of FESTIM process invocations.
 *
 * FESTIM cases are standalone Python scripts (`model.py`); the process count
 * is orchestration metadata (`FestimState.run`), never FESTIM `Settings`.
 * `processes: 1` is a plain Python launch; `processes > 1` wraps the script
 * in `mpirun -np N`. The parallel guards are shared by the Results preflight
 * and the backend runner so both surfaces report one source of truth.
 * Keeping the assembly pure makes the exact argv unit-testable without
 * spawning processes.
 *
 * @module festim-studio/common
 */

import type { FestimMpiConfig } from './festim-protocol';

/** A resolved command and argv. */
export interface FestimLaunchCommand {
    /** Executable or launcher (`mpirun` or a Python interpreter). */
    command: string;
    /** Complete argument vector. */
    args: string[];
}

/** Inputs for a `model.py` invocation. */
export interface FestimCommandOptions {
    /** Python interpreter path. */
    python: string;
    /** Generated script path. */
    script: string;
    /** MPI launch controls (`mpirun -np N` when `processes > 1`). */
    mpi?: FestimMpiConfig;
    /** Additional CLI arguments. */
    extraArgs?: string[];
}

/**
 * Normalize a positive integer runtime count.
 * @param value - Candidate value.
 * @returns The integer when it is >= 1, otherwise undefined.
 */
function positiveInteger(value: number | undefined): number | undefined {
    return value !== undefined && Number.isInteger(value) && value >= 1 ? value : undefined;
}

/**
 * Build the `mpirun` prefix for a launch, or an empty prefix when MPI is not
 * actually enabled (disabled, missing, or a single process).
 * @param mpi - MPI configuration.
 * @returns Launcher command and its leading arguments.
 */
export function buildFestimMpiLaunchPrefix(mpi?: FestimMpiConfig): string[] {
    const processes = positiveInteger(mpi?.processes);
    if (processes === undefined || processes <= 1) {
        return [];
    }
    const prefix = ['mpirun', '-np', String(processes)];
    const hosts: string[] = [];
    for (const host of mpi?.hosts ?? []) {
        const trimmed = host.trim();
        if (trimmed.length > 0 && !hosts.includes(trimmed)) {
            hosts.push(trimmed);
        }
    }
    if (hosts.length > 0) {
        prefix.push('--host', hosts.join(','));
    }
    return prefix;
}

/**
 * Build a FESTIM case invocation, optionally wrapped in `mpirun`.
 * @param options - Python interpreter, script, MPI, and extra arguments.
 * @returns Resolved command and argv.
 */
export function buildFestimRunCommand(options: FestimCommandOptions): FestimLaunchCommand {
    const prefix = buildFestimMpiLaunchPrefix(options.mpi);
    const scriptArgs = [options.script, ...(options.extraArgs ?? [])];
    if (prefix.length > 0) {
        return { command: prefix[0], args: [...prefix.slice(1), options.python, ...scriptArgs] };
    }
    return { command: options.python, args: scriptArgs };
}

/**
 * Human-readable run summary for logs and the dashboard.
 * @param mpi - MPI launch controls.
 * @returns Summary text such as `4 MPI processes`.
 */
export function describeFestimParallelism(mpi?: FestimMpiConfig): string {
    const processes = positiveInteger(mpi?.processes);
    if (processes !== undefined && processes > 1) {
        return `${processes} MPI processes`;
    }
    return 'Serial (1 MPI process)';
}

/**
 * Whether a launch runs on a single MPI process (serial `N=1`).
 *
 * This is the serial banner predicate for the Results view: any launch that
 * does not actually wrap `mpirun` (no MPI config, a single process, or an
 * invalid count) is serial. Parallel hazards (`Profile1D` truncation,
 * per-rank derived-CSV duplication) only apply when this returns false.
 * @param mpi - MPI launch controls.
 * @returns True when the launch is a plain Python invocation.
 */
export function isSerialFestimRun(mpi?: FestimMpiConfig): boolean {
    return buildFestimMpiLaunchPrefix(mpi).length === 0;
}

/**
 * Serial banner for the Results view when a launch runs at `processes: 1`.
 * The requested count is echoed so a deliberate `mpirun -np 1` and a plain
 * Python launch read the same.
 * @param mpi - MPI launch controls.
 * @returns The serial banner text, or undefined when the run is parallel.
 */
export function describeSerialFestimBanner(mpi?: FestimMpiConfig): string | undefined {
    if (!isSerialFestimRun(mpi)) {
        return undefined;
    }
    return 'Serial run: 1 MPI process (parallel guards off)';
}

/**
 * Whether an MPI request asks for more than one process.
 * @param mpi - MPI launch controls.
 * @returns True when `processes` is an integer greater than 1.
 */
export function isMultiProcessMpi(mpi?: FestimMpiConfig): boolean {
    const processes = mpi?.processes;
    return processes !== undefined && Number.isInteger(processes) && processes > 1;
}

/** Result of the parallel-launch guards for one run request. */
export interface FestimParallelGuards {
    /** Refusal error when the launch cannot run in parallel, or undefined when allowed. */
    refused?: string;
    /** Non-fatal parallel warnings (profiles, per-rank derived CSVs). */
    warnings: string[];
}

/** Whether one subdomain entry is an interior manifold (the MPI refusal trigger). */
function isInteriorManifoldSubdomain(entry: unknown): boolean {
    if (typeof entry !== 'object' || entry === null) {
        return false;
    }
    const record = entry as Record<string, unknown>;
    if (typeof record['dim'] !== 'number' || !Number.isInteger(record['dim'] as number)) {
        return false;
    }
    const placement = record['placement'] ?? record['location'] ?? record['interior'];
    if (placement === false || placement === 'exterior' || placement === 'boundary' || placement === 'outer') {
        return false;
    }
    return true;
}

/** Whether one export entry is a `Profile1D` export (truncated per rank under MPI). */
function isProfile1dExport(entry: unknown): boolean {
    if (typeof entry !== 'object' || entry === null) {
        return false;
    }
    const kind = (entry as Record<string, unknown>)['kind'];
    return typeof kind === 'string' && kind.toLowerCase().replace(/[-_\s]/g, '') === 'profile1d';
}

/** Whether one export entry writes a derived-quantity series file (duplicated per rank under MPI). */
function isDerivedSeriesExport(entry: unknown): boolean {
    if (typeof entry !== 'object' || entry === null) {
        return false;
    }
    const filename = (entry as Record<string, unknown>)['filename'];
    return typeof filename === 'string' && /\.(csv|txt)$/i.test(filename);
}

/**
 * Apply the parallel-launch guards for an `mpirun -np N` run.
 *
 * Interior manifolds refuse the launch with the documented explanation
 * (`initialise()` raises under MPI); boundary manifolds are unaffected.
 * `Profile1D` exports warn about silent per-rank truncation and derived
 * CSVs warn that per-rank duplication is folded back to one canonical file
 * after the run. Serial launches pass silently. Pure and unit-testable; the
 * backend runner and the Results preflight both call this helper.
 * @param state - Project state (or a state-like record); absent state defers to the solver.
 * @param mpi - MPI launch controls.
 * @returns The refusal (if any) and the warning list.
 */
export function checkParallelGuards(state: unknown, mpi?: FestimMpiConfig): FestimParallelGuards {
    if (!isMultiProcessMpi(mpi)) {
        return { warnings: [] };
    }
    const warnings: string[] = [];
    let refused: string | undefined;
    if (typeof state === 'object' && state !== null) {
        const record = state as Record<string, unknown>;
        const subdomains = record['subdomains'];
        if (Array.isArray(subdomains) && subdomains.some(isInteriorManifoldSubdomain)) {
            refused =
                'Interior manifolds cannot be used in parallel: initialise() raises an error under mpirun. ' +
                'Manifolds lying on the outer boundary are not affected. Run serially (processes=1).';
        }
        const exportsList = record['exports'];
        if (Array.isArray(exportsList)) {
            if (exportsList.some(isProfile1dExport)) {
                warnings.push(
                    'Profile1DExport only collects the part of the profile owned by each process under mpirun; parallel profiles are silently truncated. Prefer the serial run for profiles.'
                );
            }
            if (exportsList.some(isDerivedSeriesExport)) {
                warnings.push(
                    'Derived-quantity filenames are written by every rank under mpirun, so the CSV contains duplicated rows; the runner folds them to one canonical CSV after the run (the export value stays correct).'
                );
            }
        }
    }
    return refused !== undefined ? { refused, warnings } : { warnings };
}
