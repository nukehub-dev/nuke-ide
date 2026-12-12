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
 * Pure presentation and selection rules for the Results tab.
 *
 * This model never reads the filesystem or React state. Attempt labels and
 * coverage summaries come from the saved-run inventory, so a pinned reference
 * can be resolved after reopening a project without storing case paths.
 *
 * @module openfoam-studio/browser/widgets
 */

import type { FfnRunFieldsResult, SavedFfnRun } from '../../common/openfoam-studio-protocol';
import { normalizeOpenFOAMRunName } from '../../common/openfoam-results';

/** Sub-views inside the Results tab. */
export type OpenFOAMResultsView = 'overview' | 'fields' | 'sampling';

/** Results sub-views in workflow order. */
export const OPENFOAM_RESULTS_VIEWS: readonly { id: OpenFOAMResultsView; label: string; icon: string }[] = [
    { id: 'overview', label: 'Overview', icon: 'dashboard' },
    { id: 'fields', label: 'Fields', icon: 'layers' },
    { id: 'sampling', label: 'Sampling', icon: 'location' }
];

/** Counted writes and field identities for one saved attempt. */
export interface OpenFOAMRunFieldCoverage {
    regions: number;
    writes: number;
    fields: number;
    timeUnit: 's' | 'h';
    firstWrite?: string;
    lastWrite?: string;
}

/** Capitalize a saved-run status for display. */
function statusLabel(status: SavedFfnRun['status']): string {
    return status.charAt(0).toUpperCase() + status.slice(1);
}

/** Trimmed user-assigned display name, when one exists. */
function displayName(run: SavedFfnRun): string | undefined {
    const name = run.displayName?.trim();
    return name !== undefined && name.length > 0 ? name : undefined;
}

/**
 * Primary label for a saved attempt.
 *
 * A user-assigned name always wins. Otherwise the locale start timestamp and
 * status identify the attempt; the opaque attempt id never becomes the label.
 */
export function savedRunLabel(run: SavedFfnRun): string {
    const name = displayName(run);
    if (name !== undefined) {
        return name;
    }
    const started = Date.parse(run.startedAt);
    const stamp = Number.isFinite(started) ? new Date(started).toLocaleString() : 'Saved run';
    return `${stamp} · ${statusLabel(run.status)}`;
}

/**
 * Short status, solver, and origin detail for an attempt option or table row.
 */
export function savedRunDescription(run: SavedFfnRun): string {
    return [statusLabel(run.status), run.solver ?? run.templateId ?? 'OpenFOAM', runOrigin(run).label].join(' · ');
}

/** Where an attempt ran, with the remote host when one is recorded. */
export function runOrigin(run: SavedFfnRun): { kind: 'local' | 'remote'; label: string } {
    if (run.remote === undefined) {
        return { kind: 'local', label: 'Local' };
    }
    const host = run.remote.host?.trim();
    return { kind: 'remote', label: host !== undefined && host.length > 0 ? `Remote · ${host}` : 'Remote' };
}

/** Count distinct regions, writes, and field identities in one inventory. */
export function runFieldCoverage(inventory?: FfnRunFieldsResult): OpenFOAMRunFieldCoverage {
    if (inventory === undefined || inventory.success === false) {
        return { regions: 0, writes: 0, fields: 0, timeUnit: 's' };
    }
    const regions = Array.isArray(inventory.regions) ? inventory.regions : [];
    const fieldNames = new Set<string>();
    const writes = new Map<string, number>();
    for (const region of regions) {
        for (const time of region.times ?? []) {
            const id = typeof time.id === 'string' ? time.id : '';
            const value = Number.isFinite(time.value) ? time.value : Number(id);
            if (id.length > 0 && (!writes.has(id) || !Number.isFinite(writes.get(id)!))) {
                writes.set(id, value);
            }
            for (const field of time.fields ?? []) {
                if (typeof field.name === 'string' && field.name.length > 0) {
                    fieldNames.add(field.name);
                }
            }
        }
    }
    const ordered = [...writes.entries()].sort(([idA, valueA], [idB, valueB]) => {
        if (Number.isFinite(valueA) && Number.isFinite(valueB) && valueA !== valueB) {
            return valueA - valueB;
        }
        if (Number.isFinite(valueA) !== Number.isFinite(valueB)) {
            return Number.isFinite(valueA) ? -1 : 1;
        }
        return idA.localeCompare(idB, undefined, { numeric: true });
    });
    return {
        regions: regions.length,
        writes: ordered.length,
        fields: fieldNames.size,
        timeUnit: inventory.timeUnit ?? 's',
        ...(ordered.length === 0 ? {} : { firstWrite: ordered[0][0], lastWrite: ordered[ordered.length - 1][0] })
    };
}

/** True when an attempt can be stored as the project reference. */
export function runCanPin(run: SavedFfnRun): boolean {
    return run.templateId !== 'external' && run.id.trim().length > 0;
}

export interface AttemptFilters {
    status?: SavedFfnRun['status'];
    origin?: 'local' | 'remote';
    solver?: string;
}

export function filterSavedRuns(runs: readonly SavedFfnRun[], query: string, filters: AttemptFilters = {}): SavedFfnRun[] {
    const text = query.trim().toLowerCase();
    return runs.filter((run) => {
        const origin = runOrigin(run);
        return (
            (!filters.status || run.status === filters.status) &&
            (!filters.origin || origin.kind === filters.origin) &&
            (!filters.solver || (run.solver ?? run.templateId) === filters.solver) &&
            [savedRunLabel(run), run.status, run.solver, run.templateId, run.notes, origin.label]
                .filter(Boolean)
                .join(' ')
                .toLowerCase()
                .includes(text)
        );
    });
}

/** Resolve the pinned reference attempt from the current inventory. */
export function pinnedRun(runs: readonly SavedFfnRun[], referenceRunId?: string): SavedFfnRun | undefined {
    if (referenceRunId === undefined) {
        return undefined;
    }
    return runs.find((run) => run.id === referenceRunId && runCanPin(run));
}

/** Newest attempt by start time, with a stable id tie-break. */
function newestRun(runs: readonly SavedFfnRun[]): SavedFfnRun | undefined {
    return [...runs].sort((a, b) => {
        const left = Date.parse(a.startedAt);
        const right = Date.parse(b.startedAt);
        const leftTime = Number.isFinite(left) ? left : Number.NEGATIVE_INFINITY;
        const rightTime = Number.isFinite(right) ? right : Number.NEGATIVE_INFINITY;
        return rightTime - leftTime || a.id.localeCompare(b.id);
    })[0];
}

/**
 * Choose the attempt the Results tab should show.
 *
 * A still-existing current selection wins so a refresh does not move the user
 * away. Otherwise the project's pinned reference, then the newest completed
 * local attempt, then the newest attempt at all.
 */
export function preferredRun(
    runs: readonly SavedFfnRun[],
    referenceRunId: string | undefined,
    currentId: string | undefined
): SavedFfnRun | undefined {
    const current = currentId === undefined ? undefined : runs.find((run) => run.id === currentId);
    if (current !== undefined) {
        return current;
    }
    const pinned = pinnedRun(runs, referenceRunId);
    if (pinned !== undefined) {
        return pinned;
    }
    const completedLocal = newestRun(
        runs.filter((run) => run.result !== undefined && run.remote === undefined && run.caseDirectory !== undefined)
    );
    return completedLocal ?? newestRun(runs);
}

/**
 * Normalize attempt-name input with the backend rules.
 *
 * `''` means the name is cleared, while `undefined` means the current input
 * cannot be saved.
 */
export function normalizeRunName(value: string): string | undefined {
    return normalizeOpenFOAMRunName(value);
}

/**
 * Label a run relative to the current and pinned attempts in a comparison
 * table. The current run stays primary; a distinct reference is named.
 */
export function referenceLabel(current: SavedFfnRun | undefined, reference: SavedFfnRun | undefined): string {
    if (reference === undefined || current?.id === reference.id) {
        return 'Current run';
    }
    return `Reference · ${savedRunLabel(reference)}`;
}
