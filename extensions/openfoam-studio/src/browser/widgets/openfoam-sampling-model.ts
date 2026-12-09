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

import { generateUuid } from '@theia/core/lib/common/uuid';
import type { FfnRunField, FfnRunFieldRegion, FfnRunSampleResult } from '../../common/openfoam-studio-protocol';
import { isOpenFOAMSample, sameSampleQuantity } from '../../common/openfoam-sampling';
import type { OpenFOAMSample, SampleQuantity, SampleUnits, SampleVector } from '../../common/openfoam-sampling';

export interface SampleDraft {
    id: string;
    kind: OpenFOAMSample['kind'];
    label: string;
    region: string;
    units: SampleUnits;
    position: [string, string, string];
    end: [string, string, string];
    normal: [string, string, string];
    field?: SampleQuantity;
}

/** One request to reveal a saved sample in an already open Results surface. */
export interface OpenFOAMSampleFocusRequest {
    sampleId: string;
    /** Bumped when the same sample is requested again. */
    token: number;
}

/**
 * Draft for the saved sample a focus request names, or undefined when the
 * project no longer contains it. Drafts stay local until the user saves.
 */
export function focusedSampleDraft(
    definitions: readonly OpenFOAMSample[],
    request: OpenFOAMSampleFocusRequest | undefined
): SampleDraft | undefined {
    const definition = request === undefined ? undefined : definitions.find(({ id }) => id === request.sampleId);
    return definition === undefined ? undefined : sampleDraft(definition);
}

export function sampleDraft(sample?: OpenFOAMSample): SampleDraft {
    return {
        id: sample?.id ?? generateUuid(),
        kind: sample?.kind ?? 'point',
        label: sample?.label ?? '',
        region: sample?.region ?? '',
        units: sample?.units ?? 'm',
        position: sample ? [String(sample.position[0]), String(sample.position[1]), String(sample.position[2])] : ['0', '0', '0'],
        end: sample?.kind === 'line' ? [String(sample.end[0]), String(sample.end[1]), String(sample.end[2])] : ['1', '0', '0'],
        normal: sample?.kind === 'plane' ? [String(sample.normal[0]), String(sample.normal[1]), String(sample.normal[2])] : ['1', '0', '0'],
        field: sample?.field
    };
}

export function sampleDefinition(draft: SampleDraft): OpenFOAMSample | undefined {
    if (!draft.field) {
        return undefined;
    }
    const coordinate = (value: string) => (value.trim() ? Number(value) : NaN);
    const vector = ([x, y, z]: [string, string, string]): SampleVector => [coordinate(x), coordinate(y), coordinate(z)];
    const { name, components, dimensions, unit } = draft.field;
    const location = {
        id: draft.id,
        label: draft.label.trim(),
        region: draft.region,
        units: draft.units,
        position: vector(draft.position),
        field: { name, components, dimensions, unit }
    };
    const definition =
        draft.kind === 'point'
            ? { ...location, kind: 'point' as const }
            : draft.kind === 'plane'
              ? { ...location, kind: 'plane' as const, normal: vector(draft.normal) }
              : { ...location, kind: 'line' as const, end: vector(draft.end) };
    return isOpenFOAMSample(definition) ? definition : undefined;
}

export function sampleFieldId(field: SampleQuantity): string {
    return JSON.stringify([field.name, field.dimensions, field.components, field.unit]);
}

const UNIT_SCALE: Record<SampleUnits, number> = { m: 1, cm: 100, mm: 1000 };

/** Convert a coordinate vector between display units without changing its physical location. */
export function convertSampleVector(vector: SampleVector, from: SampleUnits, to: SampleUnits): SampleVector {
    const factor = UNIT_SCALE[to] / UNIT_SCALE[from];
    return [vector[0] * factor, vector[1] * factor, vector[2] * factor];
}

/** Snap a picked face normal to the dominant axis so the first plane edit stays predictable. */
export function dominantAxisNormal(normal: readonly [number, number, number]): SampleVector {
    const magnitudes = normal.map((value) => Math.abs(value));
    const index = magnitudes.indexOf(Math.max(...magnitudes));
    return [
        index === 0 ? Math.sign(normal[0]) || 1 : 0,
        index === 1 ? Math.sign(normal[1]) || 1 : 0,
        index === 2 ? Math.sign(normal[2]) || 1 : 0
    ];
}

export function availableSampleFields(region?: FfnRunFieldRegion): FfnRunField[] {
    const fields = new Map<string, FfnRunField>();
    for (const time of region?.times ?? []) {
        for (const field of time.fields) {
            fields.set(sampleFieldId(field), field);
        }
    }
    return [...fields.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function sampleTimes(region: FfnRunFieldRegion | undefined, field: SampleQuantity | undefined): FfnRunFieldRegion['times'] {
    if (!field) {
        return [];
    }
    return (region?.times ?? [])
        .filter((time) => time.fields.some((candidate) => sameSampleQuantity(candidate, field)))
        .sort((left, right) => right.value - left.value);
}

/** Match exact physical times and leave unavailable writes out of the difference. */
export function commonPointSamples(left: FfnRunSampleResult, right: FfnRunSampleResult) {
    const seconds = (value: number, unit: FfnRunSampleResult['timeUnit']) => (unit === 'h' ? value * 3600 : value);
    const rightByTime = new Map(
        right.rows.filter((row) => row.status === 'sampled').map((row) => [seconds(row.time, right.timeUnit), row])
    );
    return left.rows.flatMap((row) => {
        const other = rightByTime.get(seconds(row.time, left.timeUnit));
        if (row.status !== 'sampled' || !row.values || !other?.values || row.values.length !== other.values.length) {
            return [];
        }
        return [
            { current: row.timeId, reference: other.timeId, differences: row.values.map((value, index) => value - other.values![index]) }
        ];
    });
}
