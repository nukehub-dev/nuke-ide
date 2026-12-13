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

export type SampleVector = [number, number, number];
export type SampleUnits = 'm' | 'cm' | 'mm';

export interface SampleQuantity {
    name: string;
    unit: string;
    components: 1 | 3;
    dimensions: number[];
}

interface SampleLocation {
    id: string;
    label: string;
    region: string;
    field: SampleQuantity;
    position: SampleVector;
    units: SampleUnits;
}

export type OpenFOAMSample =
    | (SampleLocation & { kind: 'point' })
    | (SampleLocation & { kind: 'plane'; normal: SampleVector })
    | (SampleLocation & { kind: 'line'; end: SampleVector });

export const MAX_SAMPLES = 32;
const identifier = /^[A-Za-z][A-Za-z0-9_.-]{0,99}$/;
const safeId = /^[a-zA-Z0-9-]{1,64}$/;
const labelPattern = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,79}$/;
const vector = (value: unknown): value is SampleVector =>
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((item) => typeof item === 'number' && Number.isFinite(item) && Math.abs(item) <= 1e9);
const distinctVectors = (left: SampleVector, right: SampleVector): boolean =>
    left[0] !== right[0] || left[1] !== right[1] || left[2] !== right[2];

export function isOpenFOAMSample(value: unknown): value is OpenFOAMSample {
    if (!value || typeof value !== 'object') {
        return false;
    }
    const sample = value as Partial<OpenFOAMSample>;
    const field = sample.field;
    return (
        typeof sample.id === 'string' &&
        safeId.test(sample.id) &&
        typeof sample.label === 'string' &&
        labelPattern.test(sample.label) &&
        typeof sample.region === 'string' &&
        identifier.test(sample.region) &&
        (sample.units === 'm' || sample.units === 'cm' || sample.units === 'mm') &&
        vector(sample.position) &&
        !!field &&
        typeof field.name === 'string' &&
        identifier.test(field.name) &&
        typeof field.unit === 'string' &&
        field.unit.length > 0 &&
        field.unit.length <= 80 &&
        (field.components === 1 || field.components === 3) &&
        Array.isArray(field.dimensions) &&
        field.dimensions.length === 7 &&
        field.dimensions.every(Number.isSafeInteger) &&
        (sample.kind === 'point' ||
            (sample.kind === 'plane' && vector(sample.normal) && sample.normal.some((n) => n !== 0)) ||
            (sample.kind === 'line' && vector(sample.end) && distinctVectors(sample.position, sample.end)))
    );
}

export function validOpenFOAMSamples(value: unknown): value is OpenFOAMSample[] {
    return (
        Array.isArray(value) &&
        value.length <= MAX_SAMPLES &&
        value.every(isOpenFOAMSample) &&
        new Set(value.map(({ id }) => id)).size === value.length &&
        new Set(value.map(({ label }) => label.toLowerCase())).size === value.length
    );
}

export function sameSampleQuantity(left: SampleQuantity, right: SampleQuantity): boolean {
    return (
        left.name === right.name &&
        left.unit === right.unit &&
        left.components === right.components &&
        left.dimensions.join(',') === right.dimensions.join(',')
    );
}
