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
 * Pure view models for the shared plan and change-set review surfaces.
 *
 * Hosts map the neutral plan/change-set protocols into these structural
 * shapes. Nothing here imports nuke-core, nuke-ai, or a domain extension, so
 * the formatting and grouping helpers stay reusable by every host and unit
 * testable in the Node vitest environment.
 */

/** Kind of one reviewed state change. */
export type NukeReviewChangeKindLike = 'add' | 'update' | 'remove';

/** Structural shape of one state change rendered by the review surface. */
export interface NukeReviewChangeLike {
    /** Stable state path, for example `materials.1.D0`. */
    readonly path: string;
    /** User-facing label for the changed entry. */
    readonly label: string;
    /** Whether the entry is added, updated, or removed. */
    readonly kind: NukeReviewChangeKindLike;
    readonly before?: unknown;
    readonly after?: unknown;
}

/** Validation counts shown before and after a reviewed change. */
export interface NukeReviewValidationLike {
    readonly errors: number;
    readonly warnings: number;
    readonly valid?: boolean;
}

/** Optional provenance line for a previewed plan, step, or change set. */
export interface NukeReviewProvenanceLike {
    /** Human-readable producer, for example a capability or action id. */
    readonly source?: string;
    /** Optional supporting detail such as the matched validation issue. */
    readonly detail?: string;
    /** Whether the preview matched the active validation result. */
    readonly matchedValidationIssue?: boolean;
}

/** One preview or apply finding. */
export interface NukeReviewFindingLike {
    readonly severity: 'error' | 'warning' | 'info' | string;
    readonly message: string;
    /** Step the finding belongs to, when known. */
    readonly stepId?: string;
    /** Capability involved in the finding, when known. */
    readonly capability?: string;
}

/** Structural shape of one plan step. */
export interface NukeReviewStepLike {
    readonly id: string;
    readonly title: string;
    /** Host status such as `previewed`, `applied`, or `failed`. */
    readonly status: string;
    /** Human-readable failure or rollback note. */
    readonly error?: string;
    readonly changes: readonly NukeReviewChangeLike[];
    readonly validationBefore?: NukeReviewValidationLike;
    readonly validationAfter?: NukeReviewValidationLike;
    readonly provenance?: NukeReviewProvenanceLike;
    readonly warnings?: readonly string[];
    readonly findings?: readonly NukeReviewFindingLike[];
}

/** Structural shape of one multi-step plan. */
export interface NukeReviewPlanLike {
    readonly id: string;
    readonly title: string;
    readonly summary: string;
    /** Host status such as `previewed`, `applied`, or `failed`. */
    readonly status: string;
    readonly domain?: string;
    readonly steps: readonly NukeReviewStepLike[];
    readonly findings?: readonly NukeReviewFindingLike[];
    readonly warnings?: readonly string[];
}

/** Structural shape of one standalone change set. */
export interface NukeReviewChangeSetLike {
    readonly id?: string;
    readonly title: string;
    readonly summary: string;
    readonly changes: readonly NukeReviewChangeLike[];
    /** Capability domain, when the host knows it. */
    readonly domain?: string;
}

/** Optional confirmation copy for the apply dialog. */
export interface NukeReviewConfirmationLike {
    readonly title?: string;
    readonly summary?: string;
    readonly details?: string;
    /** Confirmation action label; defaults to `Apply`. */
    readonly applyLabel?: string;
    /** Confirmation cancel label; defaults to `Cancel`. */
    readonly cancelLabel?: string;
    /** Explicit destructive count; derived from remove changes when omitted. */
    readonly destructiveCount?: number;
}

/** One leaf-level before/after pair in a reviewed change. */
export interface NukeReviewField {
    /** Dotted leaf key inside the changed value, or `value` for a scalar. */
    readonly key: string;
    readonly before?: string;
    readonly after?: string;
}

/** One change after formatting and leaf flattening. */
export interface NukeReviewChangeView {
    readonly path: string;
    readonly label: string;
    readonly kind: NukeReviewChangeKindLike;
    readonly fields: readonly NukeReviewField[];
}

/** Changes grouped by their state path, in first-appearance order. */
export interface NukeReviewPathGroup {
    readonly path: string;
    readonly label: string;
    readonly changes: readonly NukeReviewChangeView[];
}

/** Counts used by the review header and the apply confirmation. */
export interface NukeReviewSummary {
    readonly stepCount: number;
    readonly changeCount: number;
    readonly pathCount: number;
    readonly addCount: number;
    readonly updateCount: number;
    readonly removeCount: number;
    /** Removals destroyed by Apply; equal to {@link removeCount}. */
    readonly destructiveCount: number;
    readonly domains: readonly string[];
}

/** Input accepted by {@link summarizeNukeReview}. */
export interface NukeReviewSummaryInput {
    readonly domain?: string;
    readonly steps?: readonly { readonly changes: readonly NukeReviewChangeLike[] }[];
    readonly changes?: readonly NukeReviewChangeLike[];
}

/** Longest rendered value before truncation. */
export const NUKE_REVIEW_VALUE_MAX = 180;

function isPlainObject(value: unknown): value is Record<string, unknown> {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return false;
    }
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

/** Serialize an object with sorted keys so repeated renders stay identical. */
function stableStringify(value: unknown): string | undefined {
    return JSON.stringify(value, (_key, entry: unknown) => {
        if (!isPlainObject(entry)) {
            return entry;
        }
        const sorted: Record<string, unknown> = {};
        for (const key of Object.keys(entry).sort()) {
            sorted[key] = entry[key];
        }
        return sorted;
    });
}

function truncateValue(value: string): string {
    return value.length > NUKE_REVIEW_VALUE_MAX ? `${value.slice(0, NUKE_REVIEW_VALUE_MAX - 1)}\u2026` : value;
}

/**
 * Format one reviewed value without dumping an unbounded JSON document.
 *
 * Objects and arrays are summarized deterministically (sorted object keys),
 * never as `[object Object]`; long results are truncated. Empty strings render
 * as `""` so they stay distinguishable from a missing value.
 */
export function formatNukeReviewValue(value: unknown): string {
    let rendered: string;
    if (value === undefined) {
        rendered = '\u2014';
    } else if (value === null) {
        rendered = 'null';
    } else if (typeof value === 'string') {
        rendered = value.length === 0 ? '""' : value;
    } else if (typeof value === 'number' || typeof value === 'boolean') {
        rendered = String(value);
    } else if (typeof value === 'bigint') {
        rendered = `${value.toString()}n`;
    } else if (typeof value === 'function') {
        rendered = 'function';
    } else if (typeof value === 'symbol') {
        rendered = value.toString();
    } else {
        try {
            rendered = stableStringify(value) ?? 'unserializable value';
        } catch {
            rendered = 'unserializable value';
        }
    }
    return truncateValue(rendered);
}

/**
 * Flatten one plain object into dotted leaf keys. Arrays stay one leaf, so an
 * array of nested entries is summarized rather than expanded into unstable
 * numeric keys.
 */
export function flattenNukeReviewLeaves(value: unknown, prefix = '', target: Map<string, unknown> = new Map()): Map<string, unknown> {
    if (isPlainObject(value)) {
        for (const [key, entry] of Object.entries(value)) {
            const next = prefix.length > 0 ? `${prefix}.${key}` : key;
            if (isPlainObject(entry)) {
                flattenNukeReviewLeaves(entry, next, target);
            } else {
                target.set(next, entry);
            }
        }
    } else if (prefix.length > 0) {
        target.set(prefix, value);
    }
    return target;
}

function sameValue(left: unknown, right: unknown): boolean {
    try {
        return stableStringify(left) === stableStringify(right);
    } catch {
        return left === right;
    }
}

function scalarField(before: unknown, after: unknown): NukeReviewField {
    return {
        key: 'value',
        ...(before !== undefined ? { before: formatNukeReviewValue(before) } : {}),
        ...(after !== undefined ? { after: formatNukeReviewValue(after) } : {})
    };
}

function changeReviewFields(change: NukeReviewChangeLike): NukeReviewField[] {
    const beforeValue = change.kind === 'add' ? undefined : change.before;
    const afterValue = change.kind === 'remove' ? undefined : change.after;
    const beforeIsObject = isPlainObject(beforeValue);
    const afterIsObject = isPlainObject(afterValue);
    if (!beforeIsObject && !afterIsObject) {
        return [scalarField(beforeValue, afterValue)];
    }
    // Mixed shapes read better as one before/after line than as object leaves
    // beside a synthetic `value` leaf.
    if ((beforeValue !== undefined && !beforeIsObject) || (afterValue !== undefined && !afterIsObject)) {
        return [scalarField(beforeValue, afterValue)];
    }
    const before = beforeIsObject ? flattenNukeReviewLeaves(beforeValue) : new Map<string, unknown>();
    const after = afterIsObject ? flattenNukeReviewLeaves(afterValue) : new Map<string, unknown>();
    const keys = new Set<string>([...before.keys(), ...after.keys()]);
    const fields: NukeReviewField[] = [];
    for (const key of keys) {
        const beforeLeaf = before.get(key);
        const afterLeaf = after.get(key);
        if (change.kind === 'update' && sameValue(beforeLeaf, afterLeaf)) {
            continue;
        }
        fields.push({
            key,
            ...(beforeLeaf !== undefined ? { before: formatNukeReviewValue(beforeLeaf) } : {}),
            ...(afterLeaf !== undefined ? { after: formatNukeReviewValue(afterLeaf) } : {})
        });
    }
    return fields;
}

/**
 * Group changes by their state path, preserving first-appearance order and
 * expanding each change into leaf-level before/after fields.
 */
export function groupNukeReviewChanges(changes: readonly NukeReviewChangeLike[]): NukeReviewPathGroup[] {
    const groups = new Map<string, { path: string; label: string; changes: NukeReviewChangeView[] }>();
    for (const change of changes) {
        const view: NukeReviewChangeView = {
            path: change.path,
            label: change.label,
            kind: change.kind,
            fields: changeReviewFields(change)
        };
        let group = groups.get(change.path);
        if (group === undefined) {
            group = { path: change.path, label: change.label, changes: [] };
            groups.set(change.path, group);
        }
        group.changes.push(view);
    }
    return [...groups.values()];
}

/** Count steps, changes, paths, and destructive removals for the header. */
export function summarizeNukeReview(input: NukeReviewSummaryInput): NukeReviewSummary {
    const steps = input.steps ?? [];
    const changes = [...steps.flatMap((step) => step.changes), ...(input.changes ?? [])];
    const paths = new Set<string>();
    let addCount = 0;
    let updateCount = 0;
    let removeCount = 0;
    for (const change of changes) {
        paths.add(change.path);
        if (change.kind === 'add') {
            addCount += 1;
        } else if (change.kind === 'remove') {
            removeCount += 1;
        } else {
            updateCount += 1;
        }
    }
    const domain = input.domain?.trim();
    return {
        stepCount: steps.length,
        changeCount: changes.length,
        pathCount: paths.size,
        addCount,
        updateCount,
        removeCount,
        destructiveCount: removeCount,
        domains: domain !== undefined && domain.length > 0 ? [domain] : []
    };
}

function pluralize(count: number, singular: string): string {
    return `${count} ${singular}${count === 1 ? '' : 's'}`;
}

function formatValidationCounts(counts: NukeReviewValidationLike): string {
    const parts: string[] = [];
    if (counts.errors > 0) {
        parts.push(pluralize(counts.errors, 'error'));
    }
    if (counts.warnings > 0) {
        parts.push(pluralize(counts.warnings, 'warning'));
    }
    return parts.length > 0 ? parts.join(', ') : 'clean';
}

/** Render compact validation counts, for example `2 errors, 1 warning → clean`. */
export function validationTransition(
    before: NukeReviewValidationLike | undefined,
    after: NukeReviewValidationLike | undefined
): string | undefined {
    if (before === undefined || after === undefined) {
        return undefined;
    }
    return `${formatValidationCounts(before)} \u2192 ${formatValidationCounts(after)}`;
}

/** One-line confirmation summary: steps, changes, domain, and removals. */
export function formatNukeReviewConfirmation(summary: NukeReviewSummary, domain: string | undefined): string {
    const resolvedDomain = domain?.trim() || summary.domains[0];
    const parts = [pluralize(summary.stepCount, 'step'), pluralize(summary.changeCount, 'change')];
    if (resolvedDomain !== undefined && resolvedDomain.length > 0) {
        parts.push(`domain ${resolvedDomain}`);
    }
    if (summary.destructiveCount > 0) {
        parts.push(pluralize(summary.destructiveCount, 'removal'));
    }
    return parts.join(' \u00b7 ');
}
