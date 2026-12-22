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
 * Pure planner for feature deletion.
 *
 * Given a validated document and a root feature id, computes the exact set
 * of features a cascade delete would remove: the root plus every feature
 * that transitively depends on it through `dependsOn`, a pattern/mirror
 * `source`, or a multi-transform `first`/`second` input. The same dependency
 * rules the document store uses for its refusal and cascade paths, so the
 * confirmation dialog, the store, and undo all agree on one set.
 *
 * @module nuke-cad/browser/document
 */

import { type FeatureDef, type FeatureType, type NukeCadDocument } from '../../common/cad-document';

/** Human-readable labels for feature types, for menus, dialogs, and history. */
export const CAD_FEATURE_TYPE_LABELS: Readonly<Record<FeatureType, string>> = {
    pad: 'Pad',
    pocket: 'Pocket',
    revolve: 'Revolve',
    groove: 'Groove',
    sweep: 'Sweep',
    pipe: 'Pipe',
    loft: 'Loft',
    helicalSweep: 'Helical Sweep',
    coilSweep: 'Coil Sweep',
    fillet: 'Fillet',
    chamfer: 'Chamfer',
    draft: 'Draft',
    shell: 'Shell',
    mirror: 'Mirror',
    linearPattern: 'Linear Pattern',
    circularPattern: 'Circular Pattern',
    booleanFuse: 'Boolean Fuse',
    booleanCut: 'Boolean Cut',
    booleanCommon: 'Boolean Common',
    hole: 'Hole',
    primitive: 'Primitive',
    multiTransform: 'Multi-Transform',
    lattice: 'Lattice',
    defeature: 'Defeature',
    translate: 'Move',
    import: 'Import'
};

/** Display label for a feature type (falls back to the raw type id). */
export function cadFeatureTypeLabel(type: FeatureType): string {
    return CAD_FEATURE_TYPE_LABELS[type] ?? type;
}

/**
 * Display name for a feature in history labels and deletion prompts: the
 * type label joined with the feature's own name, collapsing the common
 * generated `<type> <n>` names (`pad 3` reads as `Pad 3`).
 */
export function cadFeatureDisplayName(feature: Pick<FeatureDef, 'name' | 'type'>): string {
    const typeLabel = cadFeatureTypeLabel(feature.type);
    const name = typeof feature.name === 'string' ? feature.name.trim() : '';
    if (name.length === 0) {
        return typeLabel;
    }
    const lowered = name.toLowerCase();
    for (const prefix of [feature.type, typeLabel]) {
        if (lowered === prefix.toLowerCase()) {
            return typeLabel;
        }
        if (lowered.startsWith(`${prefix.toLowerCase()} `)) {
            return `${typeLabel} ${name.slice(prefix.length).trim()}`;
        }
    }
    return `${typeLabel} ${name}`;
}

/** One direct parent responsible for a row's removal. */
export interface FeatureDeleteCause {
    readonly parentId: string;
    readonly parentName: string;
    readonly parentType: FeatureType;
    readonly parentTypeLabel: string;
}

/** One feature a cascade delete would remove, in document order. */
export interface FeatureDeletePlanRow {
    readonly id: string;
    readonly name: string;
    readonly type: FeatureType;
    readonly typeLabel: string;
    /** Display name (`<Type> <name>`), for prompts and history labels. */
    readonly displayName: string;
    /** True for the feature the user asked to delete. */
    readonly isRoot: boolean;
    /**
     * Direct parents also being removed (document order), deduplicated:
     * every listed parent is a cause of this row's removal. Empty for a
     * root with no cyclic parents.
     */
    readonly directParentIds: readonly string[];
    /** The same parents as display-ready causes, in document order. */
    readonly causes: readonly FeatureDeleteCause[];
    /** Suppressed features still count as dependents. */
    readonly suppressed: boolean;
}

/** The full removal plan for one root feature. */
export interface FeatureDeletePlan {
    readonly rootId: string;
    /** Root plus all transitive dependents, in document order. */
    readonly rows: readonly FeatureDeletePlanRow[];
    /** Removal ids in document order (root included). */
    readonly removalIds: readonly string[];
    /** Features depending directly on the root, in document order. */
    readonly directDependentIds: readonly string[];
    /** Total features removed, root included. */
    readonly totalCount: number;
    /** Dependent features removed, root excluded. */
    readonly dependentCount: number;
}

/** Result of {@link planFeatureDelete}: an explicit plan or a refusal reason. */
export type FeatureDeletePlanResult =
    { readonly ok: true; readonly plan: FeatureDeletePlan } | { readonly ok: false; readonly error: string; readonly rootId: string };

/** Identity captured when a delete confirmation opens, for stale checks. */
export interface FeatureDeleteConfirmationSnapshot {
    readonly rootId: string;
    readonly documentEpoch: number;
    readonly revision: number;
}

/** True when the live document no longer matches a captured confirmation. */
export function isFeatureDeleteConfirmationStale(
    snapshot: FeatureDeleteConfirmationSnapshot,
    current: FeatureDeleteConfirmationSnapshot
): boolean {
    return snapshot.rootId !== current.rootId || snapshot.documentEpoch !== current.documentEpoch || snapshot.revision !== current.revision;
}

/** Direct feature parents of one feature: `dependsOn` then pattern inputs. */
function featureParentIds(feature: FeatureDef): string[] {
    const ids: string[] = [];
    const push = (id: unknown): void => {
        if (typeof id === 'string' && id.length > 0 && !ids.includes(id)) {
            ids.push(id);
        }
    };
    for (const dep of feature.dependsOn ?? []) {
        push(dep);
    }
    const params = (feature.params ?? {}) as Record<string, unknown>;
    push(params.source);
    push(params.first);
    push(params.second);
    return ids;
}

/**
 * Plan the cascade removal set for `rootId` in `doc`.
 *
 * Builds reverse adjacency once (parent -> dependents), walks it with a
 * visited set so cycles terminate and long chains stay linear, then emits
 * rows in document order. Duplicate links collapse; a diamond dependent
 * appears once with both causes. Suppressed features count as dependents.
 * A missing root is an explicit failure, never an empty plan.
 */
export function planFeatureDelete(doc: NukeCadDocument, rootId: string): FeatureDeletePlanResult {
    const featuresById = new Map<string, FeatureDef>();
    for (const feature of doc.features) {
        if (!featuresById.has(feature.id)) {
            featuresById.set(feature.id, feature);
        }
    }
    if (!featuresById.has(rootId)) {
        return { ok: false, error: `Feature '${rootId}' not found`, rootId };
    }

    // Reverse adjacency, built once; parents per feature kept for causes.
    const dependentsByParent = new Map<string, string[]>();
    const parentsByFeature = new Map<string, string[]>();
    for (const feature of doc.features) {
        if (featuresById.get(feature.id) !== feature) {
            continue;
        }
        const parents = featureParentIds(feature);
        parentsByFeature.set(feature.id, parents);
        for (const parentId of parents) {
            const siblings = dependentsByParent.get(parentId);
            if (siblings === undefined) {
                dependentsByParent.set(parentId, [feature.id]);
            } else if (!siblings.includes(feature.id)) {
                siblings.push(feature.id);
            }
        }
    }

    const removal = new Set<string>([rootId]);
    const stack = [rootId];
    while (stack.length > 0) {
        const current = stack.pop()!;
        for (const dependentId of dependentsByParent.get(current) ?? []) {
            if (!removal.has(dependentId)) {
                removal.add(dependentId);
                stack.push(dependentId);
            }
        }
    }

    const documentIndex = new Map<string, number>();
    doc.features.forEach((feature, index) => {
        if (!documentIndex.has(feature.id)) {
            documentIndex.set(feature.id, index);
        }
    });

    const rows: FeatureDeletePlanRow[] = [];
    for (const feature of doc.features) {
        if (!removal.has(feature.id) || featuresById.get(feature.id) !== feature) {
            continue;
        }
        const involvedParents = (parentsByFeature.get(feature.id) ?? [])
            .filter((parentId) => removal.has(parentId) && parentId !== feature.id)
            .sort((a, b) => (documentIndex.get(a) ?? 0) - (documentIndex.get(b) ?? 0));
        const causes: FeatureDeleteCause[] = involvedParents.map((parentId) => {
            const parent = featuresById.get(parentId)!;
            return {
                parentId,
                parentName: parent.name,
                parentType: parent.type,
                parentTypeLabel: cadFeatureTypeLabel(parent.type)
            };
        });
        rows.push({
            id: feature.id,
            name: feature.name,
            type: feature.type,
            typeLabel: cadFeatureTypeLabel(feature.type),
            displayName: cadFeatureDisplayName(feature),
            isRoot: feature.id === rootId,
            directParentIds: involvedParents,
            causes,
            suppressed: feature.suppressed === true
        });
    }

    const directDependentIds = rows.filter((row) => !row.isRoot && row.directParentIds.includes(rootId)).map((row) => row.id);
    return {
        ok: true,
        plan: {
            rootId,
            rows,
            removalIds: rows.map((row) => row.id),
            directDependentIds,
            totalCount: rows.length,
            dependentCount: rows.length - 1
        }
    };
}
