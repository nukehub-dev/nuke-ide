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

import type { FeatureDef, NukeCadAssembly, NukeCadDocument } from '../../../common/cad-document';
import type { FeatureResult } from '../../../common/nuke-cad-protocol';

export type FeatureTreeStatusFilter = 'all' | 'failed' | 'stale' | 'suppressed';

export type FeatureTreeRows = Pick<NukeCadDocument, 'datums' | 'sketches' | 'curves' | 'bodies' | 'features'> &
    Pick<NukeCadAssembly, 'instances' | 'mates'> & { readonly count: number };

function matchesStatus(feature: FeatureDef, result: FeatureResult | undefined, status: FeatureTreeStatusFilter): boolean {
    if (status === 'suppressed') {
        return feature.suppressed;
    }
    // The tree treats a feature with no build result as stale, including suppressed features.
    return status === 'all' || (result?.status ?? 'stale') === status;
}

function spacedType(type: string): string {
    return type.replace(/([a-z])([A-Z])/g, '$1 $2');
}

/** Filter visible tree rows without changing document order, references or selection. */
export function filterFeatureTree(
    doc: NukeCadDocument,
    featureResults: ReadonlyMap<string, FeatureResult>,
    query: string,
    status: FeatureTreeStatusFilter
): FeatureTreeRows {
    const text = query.trim().toLowerCase();
    const matches = (...values: (string | undefined)[]): boolean => values.some((value) => value?.toLowerCase().includes(text));

    // Build-status filters only apply to features. Resolve body metadata against the full document.
    const bodies = text ? new Map(doc.bodies.map((body) => [body.id, body])) : undefined;
    const matchesBody = (id: string, includeMaterial = true): boolean => {
        const body = bodies?.get(id);
        return matches(id, body?.name, body?.label, includeMaterial ? body?.material : undefined);
    };
    const matchesFeature = (feature: FeatureDef): boolean => {
        if (!matchesStatus(feature, featureResults.get(feature.id), status)) {
            return false;
        }
        const { id, type, name, params } = feature;
        if (!text || matches(id, name, type, spacedType(type)) || matchesBody(feature.body)) {
            return true;
        }
        switch (type) {
            case 'translate':
                return matches('Move');
            case 'multiTransform':
                return matches('Multi-Transform');
            case 'import':
                return 'sourcePath' in params && typeof params.sourcePath === 'string' && matches(params.sourcePath);
            case 'booleanFuse':
            case 'booleanCut':
            case 'booleanCommon':
                return (
                    ('targetBody' in params && typeof params.targetBody === 'string' && matchesBody(params.targetBody)) ||
                    // Only the target's material belongs to the resulting feature.
                    ('toolBodies' in params &&
                        Array.isArray(params.toolBodies) &&
                        params.toolBodies.some((tool) => matchesBody(tool, false)))
                );
            default:
                return false;
        }
    };
    function otherRows<T>(items: T[], predicate: (item: T) => boolean): T[] {
        if (status !== 'all') {
            return [];
        }
        return text ? items.filter(predicate) : items;
    }

    const { assembly } = doc;
    const rows = {
        datums: otherRows(doc.datums, (datum) => matches(datum.id, datum.name, datum.kind, spacedType(datum.kind))),
        sketches: otherRows(doc.sketches, (sketch) => matches(sketch.id, sketch.name)),
        curves: otherRows(doc.curves, (curve) => matches(curve.id, curve.name, curve.source.kind)),
        bodies: otherRows(doc.bodies, (body) => matchesBody(body.id)),
        features: text || status !== 'all' ? doc.features.filter(matchesFeature) : doc.features,
        instances: otherRows(assembly?.instances ?? [], (instance) =>
            matches(instance.id, instance.part, instance.id === assembly?.groundedInstanceId ? 'grounded' : undefined)
        ),
        mates: otherRows(assembly?.mates ?? [], (mate) =>
            matches(mate.id, mate.type, `${mate.instanceA}:${mate.connectorA}`, `${mate.instanceB}:${mate.connectorB}`)
        )
    };
    return { ...rows, count: Object.values(rows).reduce((total, section) => total + section.length, 0) };
}
