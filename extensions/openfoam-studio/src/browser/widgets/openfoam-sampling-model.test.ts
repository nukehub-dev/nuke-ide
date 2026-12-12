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

import { describe, expect, it } from 'vitest';
import type { FfnRunField, FfnRunSampleResult, FfnSampleRow } from '../../common/openfoam-studio-protocol';
import { isOpenFOAMSample, validOpenFOAMSamples } from '../../common/openfoam-sampling';
import type { OpenFOAMSample } from '../../common/openfoam-sampling';
import {
    commonPointSamples,
    convertSampleVector,
    dominantAxisNormal,
    focusedSampleDraft,
    sampleDefinition,
    sampleDraft,
    sampleTimes
} from './openfoam-sampling-model';

const field: FfnRunField = {
    name: 'T',
    label: 'Temperature',
    unit: 'K',
    dimensions: [0, 0, 0, 1, 0, 0, 0],
    components: 1,
    association: 'cell'
};
const plane: OpenFOAMSample = {
    id: 'test-plane',
    label: 'Core plane',
    kind: 'plane',
    position: [3, 5, 0],
    normal: [1, 1, 0],
    region: 'fluid',
    units: 'cm',
    field
};

const line: OpenFOAMSample = {
    id: 'test-line',
    label: 'Hot channel',
    kind: 'line',
    position: [0, 5, 0],
    end: [10, 5, 0],
    region: 'fluid',
    units: 'cm',
    field: { name: 'T', unit: 'K', components: 1, dimensions: [0, 0, 0, 1, 0, 0, 0] }
};

describe('OpenFOAM sample definitions', () => {
    it('preserves a saved plane and rejects ambiguous labels and invalid locations', () => {
        expect(sampleDraft(plane)).toMatchObject({ id: plane.id, position: ['3', '5', '0'], normal: ['1', '1', '0'], units: 'cm' });
        expect(validOpenFOAMSamples([plane])).toBe(true);
        expect(validOpenFOAMSamples([plane, { ...plane, label: 'core plane', id: 'another' }])).toBe(false);
        expect(isOpenFOAMSample({ ...plane, normal: [0, 0, 0] })).toBe(false);
        expect(isOpenFOAMSample({ ...plane, region: '' })).toBe(false);
        expect(isOpenFOAMSample({ ...plane, position: [3, Infinity, 0] })).toBe(false);
        expect(sampleDefinition({ ...sampleDraft(plane), position: ['3', '', '0'] })).toBeUndefined();
        expect(sampleDefinition({ ...sampleDraft(plane), kind: 'point' })).not.toHaveProperty('normal');
    });

    it('round-trips a line definition with distinct finite endpoints', () => {
        expect(sampleDraft(line)).toMatchObject({ id: line.id, position: ['0', '5', '0'], end: ['10', '5', '0'], units: 'cm' });
        expect(validOpenFOAMSamples([line])).toBe(true);
        expect(sampleDefinition(sampleDraft(line))).toEqual(line);
        expect(isOpenFOAMSample({ ...line, end: [0, 5, 0] })).toBe(false);
        expect(isOpenFOAMSample({ ...line, end: [10, Infinity, 0] })).toBe(false);
        expect(isOpenFOAMSample({ ...line, end: [11, 5, 0], kind: 'plane' })).toBe(false);
        expect(sampleDefinition({ ...sampleDraft(line), end: ['10', '', '0'] })).toBeUndefined();
        expect(sampleDefinition({ ...sampleDraft(line), end: ['0', '5', '0'] })).toBeUndefined();
    });

    it('selects a focused saved sample without changing the project definitions', () => {
        const definitions = [plane, line];
        const focused = focusedSampleDraft(definitions, { sampleId: line.id, token: 1 });
        expect(focused).toMatchObject({ id: line.id, label: line.label, kind: 'line', end: ['10', '5', '0'] });
        expect(focusedSampleDraft(definitions, { sampleId: 'missing', token: 2 })).toBeUndefined();
        expect(focusedSampleDraft([], undefined)).toBeUndefined();
        expect(definitions.map(({ id }) => id)).toEqual([plane.id, line.id]);
    });

    it('offers only exact written times with a physically compatible field', () => {
        const region = {
            id: 'fluid',
            label: 'Fluid',
            times: [
                { id: '1e-1', value: 0.1, fields: [field] },
                { id: '0.2', value: 0.2, fields: [{ ...field, unit: 'C' }] },
                { id: '0.3', value: 0.3, fields: [field] }
            ]
        };
        expect(sampleTimes(region, field).map(({ id }) => id)).toEqual(['0.3', '1e-1']);
    });

    it('compares identical physical times with native values and skips missing writes', () => {
        const row = (timeId: string, time: number, ...values: number[]): FfnSampleRow => ({ timeId, time, status: 'sampled', values });
        const result = (timeUnit: 's' | 'h', ...rows: FfnSampleRow[]): FfnRunSampleResult => ({
            success: true,
            findings: [],
            timeUnit,
            rows
        });
        const current = result('h', row('1e-1', 0.1, 2, 3, 4), row('0.2', 0.2, 5, 6, 7), row('0.3', 0.3, 5, 6, 7));
        const reference = result('s', row('360', 360, 1, 1, 1), row('719', 719, 10, 10, 10), {
            timeId: '1080',
            time: 1080,
            status: 'outside-region'
        });
        expect(commonPointSamples(current, reference)).toEqual([{ current: '1e-1', reference: '360', differences: [1, 2, 3] }]);
    });

    it('snaps a picked normal to its dominant axis while keeping the sign', () => {
        expect(dominantAxisNormal([0.1, -0.9, 0.2])).toEqual([0, -1, 0]);
        expect(dominantAxisNormal([0, 0, 2])).toEqual([0, 0, 1]);
        expect(dominantAxisNormal([0, 0, 0])).toEqual([1, 0, 0]);
    });

    it('round-trips a physical coordinate through display units', () => {
        const metres: [number, number, number] = [0.51, 0.04, 0.04];
        const centimetres = convertSampleVector(metres, 'm', 'cm');
        expect(centimetres).toEqual([51, 4, 4]);
        expect(convertSampleVector(centimetres, 'cm', 'mm')).toEqual([510, 40, 40]);
        expect(convertSampleVector(convertSampleVector(metres, 'm', 'mm'), 'mm', 'm')).toEqual(metres);
    });
});
