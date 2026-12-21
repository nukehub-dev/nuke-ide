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
 * Pure model for the CAD command search (no DOM, no React).
 *
 * The host maps the shared `buildCadCommands` specs into
 * `CadCommandSearchAction` entries. History holds IDs so everything else
 * comes from the current registry, including handlers and disabled reasons.
 *
 * @module nuke-cad/browser/widgets/cad-viewport
 */

/** One searchable command flattened from the document command registry. */
export interface CadCommandSearchAction {
    readonly id: string;
    readonly label: string;
    readonly shortLabel?: string;
    readonly icon: string;
    readonly pinned?: boolean;
    readonly disabled?: boolean;
    /** Concise explanation shown on a disabled row; never runs the action. */
    readonly disabledReason?: string;
    /** Section caption the action lives in (`Document`, `Additive`, …). */
    readonly group: string;
    /**
     * Transient action outside the persisted registry/pin set (e.g. Repeat
     * last feature): stays out of favorites and recents, and leads the blank
     * query's command page without displacing them.
     */
    readonly transient?: boolean;
    readonly onClick: () => void;
}

/** Maximum rows shown for one query (the popover scrolls beyond the cap). */
export const CAD_COMMAND_SEARCH_MAX_RESULTS = 12;

/** Most recent first. A repeated command moves to the front. */
export function recentCadCommandIds(ids: unknown, known: ReadonlySet<string>): string[] {
    if (!Array.isArray(ids)) {
        return [];
    }
    return [...new Set(ids.filter((id): id is string => typeof id === 'string' && known.has(id)))].slice(0, 5);
}

export interface CadCommandSearchRow {
    readonly action: CadCommandSearchAction;
    readonly heading?: 'Favorites' | 'Recent' | 'Commands';
}

/** Show each command only once. Typing always searches the full registry in its usual order. */
export function cadCommandSearchRows(
    actions: readonly CadCommandSearchAction[],
    query: string,
    recentIds: readonly string[]
): CadCommandSearchRow[] {
    if (query.trim()) {
        return filterCadCommandActions(actions, query).map((action) => ({ action }));
    }
    const remaining = new Map(actions.map((action) => [action.id, action]));
    const rows: CadCommandSearchRow[] = [];
    const append = (ids: readonly string[], heading: CadCommandSearchRow['heading']): void => {
        for (const id of ids) {
            const action = remaining.get(id);
            if (action) {
                rows.push({ action, heading });
                remaining.delete(id);
                heading = undefined;
            }
        }
    };
    append(
        actions.filter((action) => action.pinned).map((action) => action.id),
        'Favorites'
    );
    append(recentIds, 'Recent');
    // Transient actions (Repeat …) stay reachable on the blank-query command
    // page without pushing favorites and recents out of view: they take the
    // tail of the command page, after the ordinary ribbon-order commands.
    const transientIds = actions.filter((action) => action.transient === true).map((action) => action.id);
    const transientSet = new Set(transientIds);
    const plainIds = [...remaining.keys()].filter((id) => !transientSet.has(id));
    const transientPresent = transientIds.filter((id) => remaining.has(id));
    const plainSlots = Math.max(0, CAD_COMMAND_SEARCH_MAX_RESULTS - transientPresent.length);
    const orderedIds = [...plainIds.slice(0, plainSlots), ...transientPresent, ...plainIds.slice(plainSlots)].slice(
        0,
        CAD_COMMAND_SEARCH_MAX_RESULTS
    );
    append(orderedIds, rows.length ? 'Commands' : undefined);
    return rows;
}

/**
 * Case-insensitive substring match over the full label, the tile short label,
 * and the section caption. An empty/blank query returns the first
 * {@link CAD_COMMAND_SEARCH_MAX_RESULTS} actions in ribbon order.
 */
export function filterCadCommandActions(actions: readonly CadCommandSearchAction[], query: string): readonly CadCommandSearchAction[] {
    const needle = query.trim().toLowerCase();
    const matches =
        needle === ''
            ? actions
            : actions.filter((action) =>
                  [action.label, action.shortLabel ?? '', action.group].some((text) => text.toLowerCase().includes(needle))
              );
    return matches.slice(0, CAD_COMMAND_SEARCH_MAX_RESULTS);
}
