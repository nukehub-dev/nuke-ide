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

import type URI from '@theia/core/lib/common/uri';

export interface NativeSeriesQuantity {
    /** Cross-source identity including association, physical dimensions, units and component count. */
    id: string;
    label: string;
    unit: string;
}

export interface NativeSeriesRegion {
    id: string;
    label: string;
}

export interface NativeSeriesStep {
    id: string;
    value: number;
    fields: readonly { regionId: string; quantityId: string; ref: string }[];
}

/** The provider keeps frame references scoped to the selected attempt and owns conversion. */
export interface NativeFieldSeriesSource {
    label: string;
    timeUnit: string;
    steps: readonly NativeSeriesStep[];
    regions: readonly NativeSeriesRegion[];
    quantities: readonly NativeSeriesQuantity[];
    initialQuantityId: string;
    loadFrame(refs: readonly string[]): Promise<{ uri: URI; arrayName: string; orderedMeshId?: string }>;
}

export interface NativeSeriesSelection {
    timeId: string;
    quantityId?: string;
}

export function seriesTimeSeconds(value: number, unit: string): number | undefined {
    const seconds = unit === 's' ? value : unit === 'h' ? value * 3600 : undefined;
    return seconds !== undefined && Number.isFinite(seconds) ? seconds : undefined;
}

export function findSeriesTime(source: NativeFieldSeriesSource, seconds: number): NativeSeriesStep | undefined {
    const matches = source.steps.filter((step) => seriesTimeSeconds(step.value, source.timeUnit) === seconds);
    return matches.length === 1 ? matches[0] : undefined;
}

/** Start the two views at their latest unambiguous common write, with a common quantity if present. */
export function alignSeriesComparison(
    left: NativeFieldSeriesSource,
    right: NativeFieldSeriesSource
): [NativeSeriesSelection, NativeSeriesSelection] | undefined {
    for (const step of [...left.steps].reverse()) {
        const seconds = seriesTimeSeconds(step.value, left.timeUnit);
        if (seconds === undefined || findSeriesTime(left, seconds) !== step) {
            continue;
        }
        const match = findSeriesTime(right, seconds);
        if (match) {
            const available = new Set(match.fields.map(({ quantityId }) => quantityId));
            const common = new Set(step.fields.map(({ quantityId }) => quantityId).filter((id) => available.has(id)));
            const quantityId = common.has(left.initialQuantityId) ? left.initialQuantityId : common.values().next().value;
            return [
                { timeId: step.id, quantityId: quantityId ?? step.fields[0]?.quantityId },
                { timeId: match.id, quantityId: quantityId ?? match.fields[0]?.quantityId }
            ];
        }
    }
    return undefined;
}

export function selectSeriesRegions(
    step: NativeSeriesStep,
    quantityId: string,
    visible: ReadonlySet<string>
): {
    refs: string[];
    missing: string[];
    shown: string[];
} {
    const byRegion = new Map(step.fields.filter((field) => field.quantityId === quantityId).map((field) => [field.regionId, field.ref]));
    const refs: string[] = [];
    const missing: string[] = [];
    const shown: string[] = [];
    for (const id of visible) {
        const ref = byRegion.get(id);
        if (ref === undefined) {
            missing.push(id);
        } else {
            refs.push(ref);
            shown.push(id);
        }
    }
    return { refs: refs.sort(), missing, shown };
}
