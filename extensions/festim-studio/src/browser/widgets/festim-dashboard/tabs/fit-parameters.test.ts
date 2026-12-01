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

import { describe, expect, it } from 'vitest';
import { createDefaultFestimState } from '../../../../common/festim-state-schema';
import {
    applyFestimFitParameters,
    buildFestimFitCopy,
    listFestimFitParameters,
    readFestimFitParameter,
    suggestFestimFitBounds
} from './fit-parameters';

function state(): ReturnType<typeof createDefaultFestimState> {
    const value = createDefaultFestimState();
    value.metadata.name = 'TDS fit case';
    value.materials = [{ id: 1, name: 'W', d0: 4.1e-7, eD: 0.39, kS0: 1e22, eKS: 1.04 }];
    value.implicitSpecies = [{ id: 4, name: 'empty', n: 1e25 }];
    value.reactions = [{ id: 1, kind: 'arrhenius', k0: 1e-3, eK: 0.39, p0: 1e13, eP: 0.87 }];
    value.traps = [{ id: 2, k0: 1e-3, eK: 0.4, p0: 1e12, eP: 0.8, n: 1e25 }];
    value.boundaryConditions = [{ id: 1, kind: 'fixed-concentration', value: 0 }];
    value.sources = [{ id: 1, kind: 'particle', value: 1e15 }];
    value.temperature = [{ id: 1, kind: 'constant', value: 600 }];
    return value;
}

describe('fit parameter allow-list', () => {
    it('lists numeric allow-listed paths and skips callable or non-constant values', () => {
        const value = state();
        value.sources[0].value = { kind: 'callable', args: ['x', 't'], expr: 'x' };
        value.temperature = [{ id: 1, kind: 'expression', args: ['t'], expr: '300 + t' }];
        const paths = listFestimFitParameters(value).map((entry) => entry.path);
        expect(paths).toContain('materials.1.d0');
        expect(paths).toContain('materials.1.eKS');
        expect(paths).toContain('implicitSpecies.4.n');
        expect(paths).toContain('reactions.1.eP');
        expect(paths).toContain('traps.2.n');
        expect(paths).toContain('boundaryConditions.1.value');
        expect(paths).not.toContain('sources.1.value');
        expect(paths).not.toContain('temperature.1.value');
        expect(paths).not.toContain('materials.1.name');
    });

    it('reads numeric values and rejects missing paths', () => {
        const value = state();
        expect(readFestimFitParameter(value, 'materials.1.d0')).toBeCloseTo(4.1e-7);
        expect(readFestimFitParameter(value, 'reactions.1.eP')).toBeCloseTo(0.87);
        expect(readFestimFitParameter(value, 'materials.2.d0')).toBeUndefined();
        expect(readFestimFitParameter(value, 'materials.1.name')).toBeUndefined();
        expect(readFestimFitParameter(value, 'mesh.1.x')).toBeUndefined();
    });

    it('suggests bounds that enclose the current value', () => {
        const value = state();
        for (const option of listFestimFitParameters(value)) {
            expect(option.min).toBeLessThanOrEqual(option.current);
            expect(option.max).toBeGreaterThanOrEqual(option.current);
            const bounds = suggestFestimFitBounds(option.path, option.current);
            expect(bounds.min).toBeLessThanOrEqual(option.current);
            expect(bounds.max).toBeGreaterThanOrEqual(option.current);
        }
    });

    it('applies values by id without touching the original state', () => {
        const original = state();
        const copy = buildFestimFitCopy(original, {
            'materials.1.d0': 5e-7,
            'reactions.1.eP': 1.05,
            'implicitSpecies.4.n': 1.2e25
        });
        expect(copy.materials[0].d0).toBeCloseTo(5e-7);
        expect(copy.reactions[0].eP).toBeCloseTo(1.05);
        expect(copy.implicitSpecies?.[0].n).toBeCloseTo(1.2e25);
        expect(copy.metadata.name).toBe('TDS fit case (fit copy)');
        expect(copy.runHistory).toEqual([]);
        expect(original.materials[0].d0).toBeCloseTo(4.1e-7);
        expect(original.reactions[0].eP).toBeCloseTo(0.87);
        expect(original.metadata.name).toBe('TDS fit case');
    });

    it('rejects unknown paths, non-numeric targets, and non-finite values', () => {
        const value = state();
        expect(() => applyFestimFitParameters(value, { 'materials.1.name': 1 })).toThrow('allow-list');
        expect(() => applyFestimFitParameters(value, { 'materials.1.d0': Number.NaN })).toThrow('finite');
        value.sources[0].value = { kind: 'callable', args: ['x'], expr: 'x' };
        expect(() => applyFestimFitParameters(value, { 'sources.1.value': 2 })).toThrow('not a numeric value');
        value.temperature = [{ id: 1, kind: 'expression', args: ['t'], expr: '300 + t' }];
        expect(() => applyFestimFitParameters(value, { 'temperature.1.value': 400 })).toThrow('constant temperature');
    });
});
