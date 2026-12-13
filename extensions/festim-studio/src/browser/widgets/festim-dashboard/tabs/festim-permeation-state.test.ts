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
import { createDefaultFestimState } from '../../../../common/festim-state-schema';
import {
    applyProblemFamily,
    displayMeshEntry,
    driftClassName,
    formatExportTimesInput,
    formatVertexValue,
    isSymmetrySurfaceRole,
    nextFacetId,
    normalizeSurfaceRole,
    parseExportTimesInput,
    problemKindOf,
    readCsvValueLabel,
    speciesSubdomainDefaults,
    suggestBoundaryConditionForRole,
    uniformDriftWarning,
    validateDriftTerm,
    zeroVelocityWarning
} from './festim-permeation-state';

describe('readCsvValueLabel', () => {
    it('reads the quantity from the value column', () => {
        expect(readCsvValueLabel('t(s),H flux surface 2\n1,-0.003')).toBe('H flux surface 2');
        expect(readCsvValueLabel('t(s),Total H volume 1')).toBe('Total H volume 1');
        expect(readCsvValueLabel('t(s);Average H')).toBe('Average H');
    });

    it('ignores numeric or empty headers', () => {
        expect(readCsvValueLabel('')).toBeUndefined();
        expect(readCsvValueLabel('1,2\n3,4')).toBeUndefined();
        expect(readCsvValueLabel('t(s),')).toBeUndefined();
    });
});

describe('formatVertexValue', () => {
    it('keeps plain decimals down to 1e-4', () => {
        expect(formatVertexValue(0)).toBe('0');
        expect(formatVertexValue(0.001)).toBe('0.001');
        expect(formatVertexValue(0.00015)).toBe('0.00015');
        expect(formatVertexValue(1.5)).toBe('1.5');
        expect(formatVertexValue(999999)).toBe('999999');
    });

    it('uses scientific notation for very small and very large values', () => {
        expect(formatVertexValue(0.00005)).toBe('5e-5');
        expect(formatVertexValue(1.5e-7)).toBe('1.5e-7');
        expect(formatVertexValue(2.5e21)).toBe('2.5e+21');
        expect(formatVertexValue(-1.25e-9)).toBe('-1.25e-9');
    });

    it('rounds away float residue in plain decimals', () => {
        expect(formatVertexValue(0.00030000000000000003)).toBe('0.0003');
        expect(formatVertexValue(0.0010000000000000002)).toBe('0.001');
    });

    it('leaves non-finite values readable', () => {
        expect(formatVertexValue(Number.NaN)).toBe('NaN');
        expect(formatVertexValue(Number.POSITIVE_INFINITY)).toBe('Infinity');
    });
});

describe('problem-family state helpers', () => {
    it('reads the active family with continuous as the default', () => {
        const state = createDefaultFestimState();
        expect(problemKindOf(state)).toBe('continuous');
        state.problemKind = 'discontinuous';
        expect(problemKindOf(state)).toBe('discontinuous');
    });

    it('lists sorted unique volume ids for species restrictions', () => {
        const state = createDefaultFestimState();
        state.subdomains.push({ id: 3, kind: 'volume' }, { id: 1, kind: 'volume' }, { id: 3, kind: 'volume' }, { id: 1, kind: 'surface' });
        expect(speciesSubdomainDefaults(state)).toEqual([1, 3]);
    });

    it('fills only empty species restrictions and preserves authored lists', () => {
        const state = createDefaultFestimState();
        state.subdomains.push({ id: 1, kind: 'volume' }, { id: 2, kind: 'volume' });
        state.species.push({ id: 1, name: 'H', mobile: true }, { id: 2, name: 'D', mobile: true, subdomains: [2] });
        state.implicitSpecies = [
            { id: 1, n: 1e22 },
            { id: 2, n: 1e22, subdomains: [] }
        ];
        applyProblemFamily(state, 'discontinuous');
        expect(state.problemKind).toBe('discontinuous');
        expect(state.species[0].subdomains).toEqual([1, 2]);
        expect(state.species[1].subdomains).toEqual([2]);
        expect(state.implicitSpecies?.[0].subdomains).toEqual([1, 2]);
        expect(state.implicitSpecies?.[1].subdomains).toEqual([1, 2]);
    });

    it('leaves restrictions empty without volumes and keeps data on the way back', () => {
        const state = createDefaultFestimState();
        state.species.push({ id: 1, name: 'H', mobile: true });
        applyProblemFamily(state, 'discontinuous');
        expect(state.species[0].subdomains).toBeUndefined();
        expect(state.problemKind).toBe('discontinuous');
        state.subdomains.push({ id: 1, kind: 'volume' });
        state.species[0].subdomains = [1];
        applyProblemFamily(state, 'continuous');
        expect(state.problemKind).toBe('continuous');
        expect(state.species[0].subdomains).toEqual([1]);
    });

    it('assigns facet ids past surfaces, manifolds, and interfaces', () => {
        const state = createDefaultFestimState();
        state.subdomains.push({ id: 1, kind: 'volume' }, { id: 2, kind: 'surface' }, { id: 5, kind: 'volume', dim: 0 });
        state.interfaces.push({ id: 3, subdomains: [1, 1] });
        expect(nextFacetId(state)).toBe(1);
    });
});

describe('stress drift helpers', () => {
    it('names the StressDriftTerm class', () => {
        expect(driftClassName('stress')).toBe('StressDriftTerm');
    });

    it('warns on zero V_H and a uniform stress field', () => {
        const state = createDefaultFestimState();
        const constant = {
            id: 1,
            kind: 'stress' as const,
            speciesId: 1,
            subdomainId: 1,
            partialMolarVolume: 0,
            hydrostaticStress: -1e8
        };
        expect(zeroVelocityWarning(constant)).toContain('V_H = 0');
        expect(uniformDriftWarning(constant, state)).toContain('no gradient');

        const graded = {
            ...constant,
            partialMolarVolume: 2e-6,
            hydrostaticStress: { kind: 'spatial' as const, expr: '-1e8 * x[0]', args: ['x'] as Array<'x' | 't' | 'T'> }
        };
        expect(zeroVelocityWarning(graded)).toBeUndefined();
        expect(uniformDriftWarning(graded, state)).toBeUndefined();

        const timeOnly = {
            ...graded,
            hydrostaticStress: { kind: 'tCallable' as const, expr: '-1e8 * t' }
        };
        expect(uniformDriftWarning(timeOnly, state)).toContain('no gradient');

        const temperatureOnly = {
            ...graded,
            hydrostaticStress: { kind: 'callable' as const, expr: '-1e8 + 0.0 * T', args: ['T'] as Array<'x' | 't' | 'T'> }
        };
        expect(uniformDriftWarning(temperatureOnly, state)).toBeUndefined();
    });

    it('requires both stress coefficients and accepts callables', () => {
        expect(validateDriftTerm({ id: 1, kind: 'stress', speciesId: 1, subdomainId: 1 })).toContain('partial molar volume');
        expect(
            validateDriftTerm({
                id: 1,
                kind: 'stress',
                speciesId: 1,
                subdomainId: 1,
                partialMolarVolume: 2e-6,
                hydrostaticStress: { kind: 'tCallable', expr: '-1e8 * t' }
            })
        ).toBeUndefined();
    });
});

describe('surface-role boundary-condition suggestions', () => {
    it('normalizes case and -/_/space separators', () => {
        expect(normalizeSurfaceRole(' Plasma Facing ')).toBe('plasma-facing');
        expect(normalizeSurfaceRole('far_field')).toBe('far-field');
        expect(normalizeSurfaceRole('  ')).toBeUndefined();
        expect(normalizeSurfaceRole(undefined)).toBeUndefined();
    });

    it('maps gas-side aliases to a fixed-concentration hint', () => {
        for (const role of ['plasma', 'PLASMA', 'plasma-facing', 'plasma_facing', 'gas', 'front']) {
            const hint = suggestBoundaryConditionForRole(role);
            expect(hint?.kind, role).toBe('fixed-concentration');
            expect(hint?.label, role).toBe('FixedConcentrationBC');
            expect(hint?.reason, role).toContain('gas-side');
        }
    });

    it('maps coolant/back/vacuum/far-field aliases to a particle-flux hint', () => {
        for (const role of ['coolant', 'Coolant', 'back', 'vacuum', 'far-field', 'far_field']) {
            const hint = suggestBoundaryConditionForRole(role);
            expect(hint?.kind, role).toBe('particle-flux');
            expect(hint?.label, role).toBe('ParticleFluxBC');
            expect(hint?.reason, role).toContain('permeation flux');
        }
    });

    it('keeps symmetry, wall, boundary, and unknown roles inert', () => {
        expect(suggestBoundaryConditionForRole('symmetry')).toBeUndefined();
        expect(isSymmetrySurfaceRole('symmetry')).toBe(true);
        expect(isSymmetrySurfaceRole('Symmetry')).toBe(true);
        expect(suggestBoundaryConditionForRole('wall')).toBeUndefined();
        expect(suggestBoundaryConditionForRole('boundary')).toBeUndefined();
        expect(suggestBoundaryConditionForRole('first-wall')).toBeUndefined();
        expect(suggestBoundaryConditionForRole(undefined)).toBeUndefined();
        expect(isSymmetrySurfaceRole('boundary')).toBe(false);
    });
});

describe('export times input', () => {
    it('sorts and dedupes comma-separated times', () => {
        const parsed = parseExportTimesInput('10, 1, 10, 2.5');
        expect(parsed.error).toBeUndefined();
        expect(parsed.times).toEqual([1, 2.5, 10]);
        expect(parsed.warnings).toEqual([]);
        expect(formatExportTimesInput([10, 1, 10])).toBe('1, 10');
    });

    it('warns when times fall within the export-time tolerance', () => {
        const parsed = parseExportTimesInput('1, 1.000001', 0, 1e-5);
        expect(parsed.times).toEqual([1, 1.000001]);
        expect(parsed.warnings[0]).toContain('within the export-time tolerance');
    });

    it('rejects non-positive and non-finite entries without committing', () => {
        expect(parseExportTimesInput('0, 1').error).toContain('finite positive');
        expect(parseExportTimesInput('-1').error).toContain('finite positive');
        expect(parseExportTimesInput('NaN').error).toContain('finite positive');
        expect(parseExportTimesInput('  ').times).toEqual([]);
    });
});

describe('displayMeshEntry', () => {
    it('returns a display default without mutating an empty case', () => {
        const state = createDefaultFestimState();

        const mesh = displayMeshEntry(state);

        expect(state.mesh).toHaveLength(0);
        expect(mesh).toMatchObject({ id: 1, kind: 'mesh1d', coordinateSystem: 'cartesian', vertices: [0, 0.001] });
    });

    it('returns the authored mesh entry unchanged', () => {
        const state = createDefaultFestimState();
        state.mesh.push({ id: 7, kind: 'xdmf', coordinateSystem: 'cartesian', volumeFile: 'volume.xdmf', facetFile: 'facet.xdmf' });

        expect(displayMeshEntry(state)).toBe(state.mesh[0]);
    });
});
