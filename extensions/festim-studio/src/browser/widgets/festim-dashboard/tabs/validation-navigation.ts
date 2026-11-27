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
 * Validation navigation model.
 *
 * Maps validation findings and setup-checklist items to the dashboard tab and
 * the `data-festim-path` anchor that owns the affected state entry. Pure: the
 * dashboard and Results tab use these helpers to switch tabs, scroll to a
 * card, focus its first editable control, and count error/warning badges
 * without duplicating the category map in the UI.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import type { FestimValidationIssue } from '../../../../common/festim-state-schema';
import type { FestimChecklistItem } from '../../../../common/run-readiness';
import type { FestimDashboardTabId } from './tab-registry';

/** A dashboard tab plus the optional card anchor that should receive focus. */
export interface FestimFindingTarget {
    /** Dashboard tab that owns the finding. */
    tabId: FestimDashboardTabId;
    /** Value of the owning `data-festim-path` anchor; absent for tab-only navigation. */
    focusPath?: string;
}

/** Error and warning counts shown on one dashboard tab. */
export interface FestimTabBadgeCount {
    /** Error findings owned by the tab. */
    errors: number;
    /** Warning findings owned by the tab. */
    warnings: number;
}

/**
 * Category to tab ownership. Every validation category has a home; `general`
 * findings stay on Results because they describe the case as a whole.
 */
const CATEGORY_TAB: Record<FestimValidationIssue['category'], FestimDashboardTabId> = {
    mesh: 'mesh',
    subdomains: 'mesh',
    materials: 'materials',
    species: 'species-reactions',
    implicitSpecies: 'species-reactions',
    traps: 'species-reactions',
    reactions: 'species-reactions',
    sources: 'sources-ics',
    initialConditions: 'sources-ics',
    boundaryConditions: 'boundary-conditions',
    temperature: 'temperature-heat',
    heatProblem: 'temperature-heat',
    coupledProblem: 'temperature-heat',
    driftTerms: 'drift',
    enclosures: 'enclosures',
    interfaces: 'interfaces',
    settings: 'settings',
    run: 'settings',
    exports: 'exports',
    general: 'results'
};

/** Tabs that always receive a badge entry, including zero counts. */
const EMPTY_BADGE_COUNTS: Record<FestimDashboardTabId, FestimTabBadgeCount> = {
    mesh: { errors: 0, warnings: 0 },
    materials: { errors: 0, warnings: 0 },
    'species-reactions': { errors: 0, warnings: 0 },
    'sources-ics': { errors: 0, warnings: 0 },
    'boundary-conditions': { errors: 0, warnings: 0 },
    drift: { errors: 0, warnings: 0 },
    'temperature-heat': { errors: 0, warnings: 0 },
    enclosures: { errors: 0, warnings: 0 },
    interfaces: { errors: 0, warnings: 0 },
    manifolds: { errors: 0, warnings: 0 },
    settings: { errors: 0, warnings: 0 },
    exports: { errors: 0, warnings: 0 },
    results: { errors: 0, warnings: 0 }
};

const KNOWN_TAB_IDS: ReadonlySet<string> = new Set(Object.keys(EMPTY_BADGE_COUNTS));

/** Severity order used by the next/previous issue flow. */
const SEVERITY_RANK: Record<FestimValidationIssue['severity'], number> = {
    error: 0,
    warning: 1,
    info: 2
};

/**
 * Whether a checklist `fixAction` names a dashboard tab. The checklist stores
 * the tab id as a plain string, so validate before using it as a target.
 */
export function isFestimDashboardTabId(value: unknown): value is FestimDashboardTabId {
    return typeof value === 'string' && KNOWN_TAB_IDS.has(value);
}

/**
 * Split a state path into non-empty segments. Bracket indexers are accepted as
 * dotted segments (`boundaryConditions[2].value` → `boundaryConditions.2.value`)
 * because the backend validator uses both notations.
 */
function pathSegments(raw: string): string[] {
    const dotted = raw.replace(/\[\s*['"]?([^\]'"]+)['"]?\s*\]/g, '.$1');
    return dotted
        .split('.')
        .map((segment) => segment.trim())
        .filter((segment) => segment.length > 0);
}

/**
 * Resolve the focus path for a finding. List entries keep their collection and
 * entry id (`materials.3.d0` → `materials.3`); settings and run stay on their
 * section root because their cards are organized by panel, not by list id.
 */
function focusPathFor(issue: FestimValidationIssue): string | undefined {
    if (typeof issue.path !== 'string') {
        return undefined;
    }
    const segments = pathSegments(issue.path);
    if (segments.length === 0) {
        return undefined;
    }
    if ((CATEGORY_TAB[issue.category] ?? 'results') === 'results') {
        return undefined;
    }
    const first = segments[0];
    if (first === 'settings' || first === 'run') {
        return first;
    }
    return segments.length > 1 ? `${segments[0]}.${segments[1]}` : first;
}

/**
 * Map a validation finding to its dashboard tab and owning card anchor.
 * @param issue - Validation finding from {@link validateFestimState} or the backend validator.
 * @returns The tab and optional focus path; never throws on odd paths.
 */
export function findingTarget(issue: FestimValidationIssue): FestimFindingTarget {
    const tabId = CATEGORY_TAB[issue.category] ?? 'results';
    const focusPath = focusPathFor(issue);
    return focusPath !== undefined ? { tabId, focusPath } : { tabId };
}

/**
 * Map a setup-checklist item to a finding target. The item's `fixAction` names
 * the owning tab; when a computed finding already targets that tab, its card
 * anchor is preferred so the checklist focuses a concrete entry.
 * @param item - Setup Checklist row.
 * @param issues - Findings available to the Results tab (may be empty).
 * @returns The owning tab and, when a matching finding exists, its focus path.
 */
export function checklistTarget(item: FestimChecklistItem, issues: readonly FestimValidationIssue[]): FestimFindingTarget {
    const tabId = isFestimDashboardTabId(item.fixAction) ? item.fixAction : 'results';
    let tabOnly: FestimFindingTarget | undefined;
    for (const issue of orderedFindings(issues)) {
        const target = findingTarget(issue);
        if (target.tabId !== tabId) {
            continue;
        }
        if (target.focusPath !== undefined) {
            return target;
        }
        tabOnly ??= target;
    }
    return tabOnly ?? { tabId };
}

/**
 * Count errors and warnings per tab. Informational findings do not badge a
 * tab; every known tab is present with zero counts so callers can index safely.
 * @param issues - Validation findings to count.
 * @returns Badge counts keyed by dashboard tab id.
 */
export function badgeCounts(issues: readonly FestimValidationIssue[]): Record<FestimDashboardTabId, FestimTabBadgeCount> {
    const counts = {} as Record<FestimDashboardTabId, FestimTabBadgeCount>;
    for (const [id, empty] of Object.entries(EMPTY_BADGE_COUNTS)) {
        counts[id as FestimDashboardTabId] = { ...empty };
    }
    for (const issue of issues) {
        if (issue.severity !== 'error' && issue.severity !== 'warning') {
            continue;
        }
        const { tabId } = findingTarget(issue);
        counts[tabId][issue.severity === 'error' ? 'errors' : 'warnings'] += 1;
    }
    return counts;
}

/** Deterministic string comparison independent of the runtime locale. */
function compareText(left: string, right: string): number {
    if (left === right) {
        return 0;
    }
    return left < right ? -1 : 1;
}

/**
 * Order findings for the next/previous issue flow: errors, then warnings,
 * then info; inside a severity by normalized focus path, message, and code.
 * The input array is not mutated.
 * @param issues - Validation findings to order.
 * @returns A new, deterministic array.
 */
export function orderedFindings(issues: readonly FestimValidationIssue[]): FestimValidationIssue[] {
    const rank = (issue: FestimValidationIssue): number => SEVERITY_RANK[issue.severity] ?? 3;
    return [...issues].sort((left, right) => {
        const severity = rank(left) - rank(right);
        if (severity !== 0) {
            return severity;
        }
        const path = compareText(findingTarget(left).focusPath ?? '', findingTarget(right).focusPath ?? '');
        if (path !== 0) {
            return path;
        }
        const message = compareText(left.message ?? '', right.message ?? '');
        if (message !== 0) {
            return message;
        }
        return compareText(left.code ?? '', right.code ?? '');
    });
}
