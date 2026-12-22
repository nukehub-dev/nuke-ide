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
 * Pure presentation model for one document parameter's referrers.
 *
 * Input rows come from `CadDocumentStore.collectParameterUsages`
 * (`ParamReferrer[]`, in collector order). Referrers are grouped by kind and
 * stable object id with a nested map, so one sketch used by two dimensions
 * appears once with both detail lines beneath it. The original count
 * semantics are preserved: total uses is the referrer count, items are the
 * distinct objects. Detail lines are the collector's own labels, verbatim —
 * this model never infers a dependency chain the collector did not return.
 *
 * @module nuke-cad/browser/widgets/outline-panel
 */

import type { ParamReferrer, ParameterUsage } from '../../document/cad-document-store';

/** Object kinds a parameter use can point at, and a reveal target can name. */
export type ParamUsageTargetKind = ParamReferrer['kind'];

/** Typed target handed to the Feature Tree reveal path. Identity is kind + stable id, never a display name. */
export interface ParamUsageRevealTarget {
    readonly kind: ParamUsageTargetKind;
    readonly id: string;
}

/**
 * Coarse label of one collector detail string. This only names the prefix
 * the collector itself emitted (`dimension '…'`, `constraint '…'`, `x(t)`,
 * `via sketch '…'`, `via curve '…'`, `dependent`); it adds no graph facts.
 */
export type ParamUsageDetailKind = 'dimension' | 'constraint' | 'curve-expression' | 'via-sketch' | 'via-curve' | 'dependent' | 'other';

/** One referrer, kept verbatim, with its classified detail label. */
export interface ParamUsageDetailLine {
    readonly kind: ParamUsageDetailKind;
    /** The collector's detail text, unchanged. */
    readonly text: string;
    readonly referrer: ParamReferrer;
}

/** All uses of one parameter by one distinct sketch, curve or feature. */
export interface ParamUsageGroup {
    readonly target: ParamUsageRevealTarget;
    /** First referrer's human label for this object (the collector's name). */
    readonly label: string;
    /** Heading text: the label, or the stable id when the label is empty. */
    readonly heading: string;
    /** Detail lines in collector order; repeated lines are preserved. */
    readonly details: readonly ParamUsageDetailLine[];
    /** Number of uses attributed to this object. */
    readonly useCount: number;
}

/** Grouped view of one parameter's uses. */
export interface ParamUsageSummary {
    /** Total uses: the raw referrer count (the count the row has always shown). */
    readonly totalUses: number;
    /** Distinct objects: one per sketch/curve/feature group. */
    readonly itemCount: number;
    readonly groups: readonly ParamUsageGroup[];
}

/** Presentation model for one parameter row (name/value plus grouped uses). */
export interface ParameterUsageModel {
    readonly name: string;
    readonly value: number;
    readonly totalUses: number;
    readonly itemCount: number;
    readonly groups: readonly ParamUsageGroup[];
}

/** Classify one collector detail string by its own prefix. */
export function classifyParamUsageDetail(detail: string): ParamUsageDetailKind {
    if (detail.startsWith("dimension '")) {
        return 'dimension';
    }
    if (detail.startsWith("constraint '")) {
        return 'constraint';
    }
    if (detail === 'x(t)' || detail === 'y(t)' || detail === 'z(t)') {
        return 'curve-expression';
    }
    if (detail.startsWith("via sketch '")) {
        return 'via-sketch';
    }
    if (detail.startsWith("via curve '")) {
        return 'via-curve';
    }
    if (detail === 'dependent') {
        return 'dependent';
    }
    return 'other';
}

/**
 * Group referrers by kind + stable id (nested map), preserving collector
 * order for both groups (first appearance) and detail lines within a group.
 * Same-name objects with different ids stay distinct; a sketch and a feature
 * sharing an id string stay distinct because the kind is part of the key.
 */
export function buildParamUsageSummary(referrers: readonly ParamReferrer[]): ParamUsageSummary {
    const byKind = new Map<ParamUsageTargetKind, Map<string, { label: string; details: ParamUsageDetailLine[] }>>();
    const ordered: { target: ParamUsageRevealTarget; label: string; details: ParamUsageDetailLine[] }[] = [];
    for (const referrer of referrers) {
        let byId = byKind.get(referrer.kind);
        if (byId === undefined) {
            byId = new Map();
            byKind.set(referrer.kind, byId);
        }
        let group = byId.get(referrer.id);
        if (group === undefined) {
            group = { label: referrer.label, details: [] };
            byId.set(referrer.id, group);
            ordered.push({ target: { kind: referrer.kind, id: referrer.id }, label: group.label, details: group.details });
        }
        group.details.push({ kind: classifyParamUsageDetail(referrer.detail), text: referrer.detail, referrer });
    }
    const groups: ParamUsageGroup[] = ordered.map((group) => ({
        target: group.target,
        label: group.label,
        heading: group.label.length > 0 ? group.label : group.target.id,
        details: group.details,
        useCount: group.details.length
    }));
    return { totalUses: referrers.length, itemCount: groups.length, groups };
}

/** Build the presentation model for one `ParameterUsage` row. */
export function buildParameterUsageModel(usage: ParameterUsage): ParameterUsageModel {
    const summary = buildParamUsageSummary(usage.usedBy);
    return { name: usage.name, value: usage.value, totalUses: summary.totalUses, itemCount: summary.itemCount, groups: summary.groups };
}

/** Button/count text for the total uses, e.g. `4 uses` / `1 use`. */
export function formatParamUseCount(totalUses: number): string {
    return totalUses === 1 ? '1 use' : `${totalUses} uses`;
}

/** Summary line over the totals, e.g. `4 uses in 3 items` / `1 use in 1 item`. */
export function formatParamUsageSummary(summary: Pick<ParamUsageSummary, 'totalUses' | 'itemCount'>): string {
    const itemText = summary.itemCount === 1 ? '1 item' : `${summary.itemCount} items`;
    return `${formatParamUseCount(summary.totalUses)} in ${itemText}`;
}

/** Structural subset of a document needed to validate a reveal target. */
export interface ParamUsageDocumentLike {
    readonly sketches: readonly { readonly id: string }[];
    readonly curves: readonly { readonly id: string }[];
    readonly features: readonly { readonly id: string }[];
}

/**
 * Whether a reveal target names an object present in `document`. Display
 * names and positions are never consulted — only kind + stable id.
 */
export function isParamUsageRevealTargetInDocument(target: ParamUsageRevealTarget, document: ParamUsageDocumentLike): boolean {
    const objects = target.kind === 'sketch' ? document.sketches : target.kind === 'curve' ? document.curves : document.features;
    return objects.some((entry) => entry.id === target.id);
}
