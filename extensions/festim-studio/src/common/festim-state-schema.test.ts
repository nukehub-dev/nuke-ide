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

import { describe, it, expect } from 'vitest';
import {
    FESTIM_DEFAULT_PETSC_OPTIONS,
    FESTIM_STATE_SCHEMA_VERSION,
    assignRegionLinkIds,
    createDefaultFestimState,
    createDefaultFestimSettings,
    normalizeElementImmobile,
    validateFestimState
} from './festim-state-schema';

/** Build a minimal valid populated 1D case covering the new fields. */
function createValidState() {
    const state = createDefaultFestimState();
    state.mesh.push({ id: 1, kind: 'mesh1d', vertices: [0, 0.01, 0.02], coordinateSystem: 'cartesian' });
    state.materials.push({ id: 1, name: 'W', d0: 1e-10, eD: 0.5, solubilityLaw: 'sievert', kS0: 1e20, eKS: 0.3 });
    state.subdomains.push({ id: 1, kind: 'volume', borders: [0, 0.02], materialId: 1 });
    state.subdomains.push({ id: 1, kind: 'surface', x: 0 });
    state.species.push({ id: 1, name: 'H', mobile: true });
    state.sources.push({ id: 1, kind: 'particle', value: 1e10, volumeId: 1, speciesId: 1 });
    state.temperature.push({ id: 1, kind: 'constant', value: 300 });
    state.settings.transient = true;
    state.settings.finalTime = 10;
    state.settings.stepsize = { initialValue: 0.5 };
    state.exports.push({ id: 1, kind: 'TotalVolume', speciesId: 1, filename: 'total.csv' });
    return state;
}

describe('FESTIM state schema', () => {
    it('pins the schema version', () => {
        expect(FESTIM_STATE_SCHEMA_VERSION).toBe('0.1.0');
    });

    it('creates an empty default state with solver-settings defaults', () => {
        const state = createDefaultFestimState();
        expect(state.mesh).toEqual([]);
        expect(state.subdomains).toEqual([]);
        expect(state.materials).toEqual([]);
        expect(state.species).toEqual([]);
        expect(state.implicitSpecies).toEqual([]);
        expect(state.traps).toEqual([]);
        expect(state.reactions).toEqual([]);
        expect(state.sources).toEqual([]);
        expect(state.initialConditions).toEqual([]);
        expect(state.boundaryConditions).toEqual([]);
        expect(state.temperature).toEqual([]);
        expect(state.exports).toEqual([]);
        expect(state.enclosures).toEqual([]);
        expect(state.interfaces).toEqual([]);
        expect(state.driftTerms).toEqual([]);
        expect(state.heatProblem).toEqual([]);
        expect(state.coupledProblem).toEqual([]);
        expect(state.settings).toEqual(createDefaultFestimSettings());
        expect(state.settings.convergenceCriterion).toBe('residual');
        expect(state.settings.elementDegree).toBe(1);
    });

    it('seeds the curated PETSc defaults into new settings', () => {
        expect(createDefaultFestimSettings().petscOptions).toEqual({ ...FESTIM_DEFAULT_PETSC_OPTIONS });
        expect(FESTIM_DEFAULT_PETSC_OPTIONS['snes_type']).toBe('newtonls');
        expect(FESTIM_DEFAULT_PETSC_OPTIONS['snes_atol']).toBe(undefined);
        expect(createDefaultFestimSettings().showProgressBar).toBe(true);
    });

    it('refuses SNES keys in petscOptions with cause and fix', () => {
        const state = createValidState();
        (state.settings as unknown as Record<string, unknown>).petscOptions = { snes_atol: 1e-10 };
        const issues = validateFestimState(state).issues;
        expect(issues.some((issue) => issue.code === 'snes-option-from-settings')).toBe(true);
        expect(issues.find((issue) => issue.code === 'snes-option-from-settings')?.suggestion).toContain('atol');

        const badValue = createValidState();
        (badValue.settings as unknown as Record<string, unknown>).petscOptions = { snes_type: { nested: true } };
        expect(validateFestimState(badValue).issues.some((issue) => issue.code === 'invalid-petsc-options')).toBe(true);
    });

    it('normalizes the immobile element P to CG', () => {
        expect(normalizeElementImmobile('P')).toBe('CG');
        expect(normalizeElementImmobile('P→CG')).toBe('CG');
        expect(normalizeElementImmobile('DG')).toBe('DG');
        expect(normalizeElementImmobile('invalid')).toBe(undefined);
        const state = createValidState();
        (state.settings as unknown as Record<string, unknown>).elementImmobile = 'P';
        expect(validateFestimState(state).valid).toBe(true);
    });

    it('validates showProgressBar and refuses handoff fields in settings', () => {
        const badProgress = createValidState();
        (badProgress.settings as unknown as Record<string, unknown>).showProgressBar = 'yes';
        expect(validateFestimState(badProgress).issues.some((issue) => issue.code === 'invalid-show-progress-bar')).toBe(true);

        const handoff = createValidState();
        (handoff.settings as unknown as Record<string, unknown>).openmcTallyImport = { tallyId: 1 };
        expect(validateFestimState(handoff).issues.some((issue) => issue.code === 'unsupported-handoff-field')).toBe(true);
    });

    it('validates the default empty state as valid', () => {
        expect(validateFestimState(createDefaultFestimState()).valid).toBe(true);
        expect(validateFestimState(createDefaultFestimState()).summary).toEqual({ errors: 0, warnings: 0, info: 0 });
    });

    it('rejects zero and duplicate subdomain ids', () => {
        const state = createDefaultFestimState();
        state.subdomains.push({ id: 0, kind: 'volume' });
        const zeroResult = validateFestimState(state);
        expect(zeroResult.valid).toBe(false);
        expect(zeroResult.issues[0].code).toBe('zero-id');

        const duplicate = createDefaultFestimState();
        duplicate.subdomains.push({ id: 1, kind: 'volume' }, { id: 1, kind: 'volume' });
        const duplicateResult = validateFestimState(duplicate);
        expect(duplicateResult.valid).toBe(false);
        expect(duplicateResult.issues.some((issue) => issue.code === 'duplicate-id')).toBe(true);
    });

    it('allows the same id for a volume and a surface subdomain', () => {
        const state = createDefaultFestimState();
        state.subdomains.push({ id: 1, kind: 'volume' }, { id: 1, kind: 'surface' });
        expect(validateFestimState(state).valid).toBe(true);
    });

    it('rejects invalid solver settings', () => {
        const state = createDefaultFestimState();
        state.settings.atol = 0;
        state.settings.transient = true;
        const result = validateFestimState(state);
        expect(result.valid).toBe(false);
        expect(result.issues.some((issue) => issue.code === 'invalid-atol')).toBe(true);
        expect(result.issues.some((issue) => issue.code === 'missing-final-time')).toBe(true);
    });

    it('validates a populated 1D case as valid', () => {
        expect(validateFestimState(createValidState()).valid).toBe(true);
    });

    it('rejects bad volume borders', () => {
        const state = createValidState();
        state.subdomains[0].borders = [0.02, 0.01];
        const result = validateFestimState(state);
        expect(result.valid).toBe(false);
        expect(result.issues.some((issue) => issue.code === 'invalid-borders')).toBe(true);
    });

    it('rejects materials missing diffusion values', () => {
        const state = createValidState();
        delete state.materials[0].d0;
        const result = validateFestimState(state);
        expect(result.valid).toBe(false);
        expect(result.issues.some((issue) => issue.code === 'missing-diffusion')).toBe(true);
    });

    it('accepts per-species map materials with paired keys', () => {
        const state = createValidState();
        state.materials[0].d0 = { H: 1e-10 };
        state.materials[0].eD = { H: 0.5 };
        state.materials[0].kS0 = { H: 1e20 };
        state.materials[0].eKS = { H: 0.3 };
        expect(validateFestimState(state).valid).toBe(true);
    });

    it('rejects per-species maps with mismatched keys', () => {
        const state = createValidState();
        state.materials[0].d0 = { H: 1e-10 };
        state.materials[0].eD = { D: 0.5 };
        const result = validateFestimState(state);
        expect(result.valid).toBe(false);
        expect(result.issues.some((issue) => issue.code === 'mismatched-material-keys')).toBe(true);
    });

    it('rejects float/dict mixing within a pair', () => {
        const state = createValidState();
        state.materials[0].d0 = { H: 1e-10 };
        const result = validateFestimState(state);
        expect(result.valid).toBe(false);
        expect(result.issues.some((issue) => issue.code === 'mixed-material-form')).toBe(true);
    });

    it('accepts thermal callables of T and rejects other thermal callables', () => {
        const state = createValidState();
        state.materials[0].thermalConductivity = { kind: 'callable', expr: '100.0 - 0.01 * T', args: ['T'] };
        state.materials[0].density = 19000;
        state.materials[0].heatCapacity = 134;
        expect(validateFestimState(state).valid).toBe(true);

        const invalid = createValidState();
        invalid.materials[0].thermalConductivity = { kind: 'callable', expr: 'x[0] + T', args: ['x', 'T'] };
        expect(validateFestimState(invalid).issues.some((issue) => issue.code === 'invalid-thermal-callable')).toBe(true);
    });

    it('rejects x or T in a time-only callable', () => {
        const state = createValidState();
        state.boundaryConditions.push({
            id: 1,
            kind: 'fixed-concentration',
            surfaceId: 1,
            speciesId: 1,
            value: { kind: 'tCallable', expr: 'x[0] + t' }
        });
        expect(validateFestimState(state).issues.some((issue) => issue.code === 't-callable-spatial')).toBe(true);

        const thermal = createValidState();
        thermal.boundaryConditions.push({
            id: 1,
            kind: 'fixed-concentration',
            surfaceId: 1,
            speciesId: 1,
            value: { kind: 'tCallable', expr: 'T + t' }
        });
        expect(validateFestimState(thermal).issues.some((issue) => issue.code === 't-callable-spatial')).toBe(true);

        const validTimeOnly = createValidState();
        validTimeOnly.boundaryConditions.push({
            id: 1,
            kind: 'fixed-concentration',
            surfaceId: 1,
            speciesId: 1,
            value: { kind: 'tCallable', expr: '1.0 if t < 10 else 2.0' }
        });
        expect(validateFestimState(validTimeOnly).valid).toBe(true);
    });

    it('rejects id collisions per namespace', () => {
        const materials = createValidState();
        materials.materials.push({ id: 1, name: 'Be', d0: 1e-9, eD: 0.4 });
        expect(validateFestimState(materials).issues.some((issue) => issue.code === 'duplicate-id')).toBe(true);

        const species = createValidState();
        species.species.push({ id: 1, name: 'D', mobile: true });
        expect(validateFestimState(species).issues.some((issue) => issue.code === 'duplicate-id')).toBe(true);

        const crossNamespace = createValidState();
        crossNamespace.boundaryConditions.push({ id: 1, kind: 'fixed-concentration', surfaceId: 1, speciesId: 1, value: 1 });
        expect(validateFestimState(crossNamespace).valid).toBe(true);
    });

    it('enforces coordinate-system rules', () => {
        const invalid = createValidState();
        (invalid.mesh[0] as unknown as Record<string, unknown>).coordinateSystem = 'invalid-system';
        expect(validateFestimState(invalid).issues.some((issue) => issue.code === 'invalid-coordinate-system')).toBe(true);

        const negativeRadius = createValidState();
        negativeRadius.mesh[0].coordinateSystem = 'spherical';
        negativeRadius.mesh[0].vertices = [-0.01, 0.01];
        negativeRadius.subdomains[0].borders = [-0.01, 0.01];
        expect(validateFestimState(negativeRadius).issues.some((issue) => issue.code === 'invalid-radius')).toBe(true);

        const cylindrical = createValidState();
        cylindrical.mesh[0].coordinateSystem = 'cylindrical';
        expect(validateFestimState(cylindrical).valid).toBe(true);
    });

    it('checks volume borders tile the mesh domain', () => {
        const mismatch = createValidState();
        mismatch.subdomains[0].borders = [0, 0.015];
        expect(validateFestimState(mismatch).issues.some((issue) => issue.code === 'invalid-tiling')).toBe(true);

        const gap = createValidState();
        gap.subdomains[0].borders = [0, 0.01];
        gap.subdomains.push({ id: 2, kind: 'volume', borders: [0.011, 0.02], materialId: 1 });
        expect(validateFestimState(gap).issues.some((issue) => issue.code === 'invalid-tiling')).toBe(true);
    });

    it('accepts immobile species', () => {
        const state = createValidState();
        state.species[0].mobile = false;
        expect(validateFestimState(state).valid).toBe(true);
    });

    it('accepts the full boundary-condition vocabulary', () => {
        const state = createValidState();
        state.boundaryConditions.push({ id: 1, kind: 'fixed-temperature', surfaceId: 1, value: 300 });
        state.boundaryConditions.push({ id: 2, kind: 'heat-flux', surfaceId: 1, value: 100 });
        state.boundaryConditions.push({ id: 3, kind: 'henry', surfaceId: 1, speciesId: 1, h0: 1e20, eH: 0.3, pressure: 1e5 });
        state.boundaryConditions.push({ id: 4, kind: 'outflow', surfaceId: 1, speciesId: 1 });
        state.boundaryConditions.push({
            id: 5,
            kind: 'surface-reaction',
            surfaceId: 1,
            reactantIds: [1],
            gasPressure: 1e5,
            kR0: 1e-10,
            eKr: 0.5,
            kD0: 1e-10,
            eKd: 0.5
        });
        expect(validateFestimState(state).valid).toBe(true);
    });

    it('rejects unsupported boundary-condition kinds', () => {
        const state = createValidState();
        state.boundaryConditions.push({ id: 1, kind: 'unknown-kind' as 'fixed-temperature', surfaceId: 1, value: 300 });
        expect(validateFestimState(state).issues.some((issue) => issue.code === 'unsupported-bc-kind')).toBe(true);
    });

    it('rejects weak enforcement without a penalty', () => {
        const state = createValidState();
        state.boundaryConditions.push({ id: 1, kind: 'fixed-concentration', surfaceId: 1, speciesId: 1, value: 1, enforceWeakly: true });
        expect(validateFestimState(state).issues.some((issue) => issue.code === 'missing-penalty')).toBe(true);
    });

    it('rejects invalid solver element choices', () => {
        const state = createValidState();
        (state.settings as unknown as Record<string, unknown>).elementImmobile = 'invalid';
        expect(validateFestimState(state).issues.some((issue) => issue.code === 'invalid-element-immobile')).toBe(true);
    });

    it('accepts implicit species and traps', () => {
        const state = createValidState();
        state.species.push({ id: 2, name: 'Trapped-H', mobile: false });
        state.implicitSpecies = [{ id: 1, name: 'Empty sites', n: 1e23, others: [2] }];
        state.traps = [{ id: 1, name: 'Trap 1', mobileSpeciesId: 1, k0: 1e-10, eK: 0.5, p0: 1e10, eP: 0.4, n: 1e23, volumeId: 1 }];
        expect(validateFestimState(state).valid).toBe(true);

        const invalid = createValidState();
        invalid.traps = [{ id: 1, mobileSpeciesId: 99, k0: 1e-10, eK: 0.5, volumeId: 1 }];
        expect(validateFestimState(invalid).issues.some((issue) => issue.code === 'unknown-species')).toBe(true);
    });

    it('validates implicit species density', () => {
        const state = createValidState();
        state.implicitSpecies = [{ id: 1, n: { kind: 'callable', expr: '1e23', args: ['x', 't'] } }];
        expect(validateFestimState(state).valid).toBe(true);

        const missing = createValidState();
        missing.implicitSpecies = [{ id: 1 }];
        expect(validateFestimState(missing).issues.some((issue) => issue.code === 'missing-implicit-density')).toBe(true);
    });

    it('enforces Arrhenius p_0/E_p rules', () => {
        const withoutProduct = createValidState();
        withoutProduct.reactions.push({ id: 1, kind: 'arrhenius', reactants: [1], volumeId: 1, k0: 1e-10, eK: 0.5, p0: 1e10, eP: 0.4 });
        expect(validateFestimState(withoutProduct).issues.some((issue) => issue.code === 'invalid-p0-without-product')).toBe(true);

        const withProduct = createValidState();
        withProduct.species.push({ id: 2, name: 'He-3', mobile: false });
        withProduct.reactions.push({ id: 1, kind: 'arrhenius', reactants: [1], products: [2], volumeId: 1, k0: 1e-10, eK: 0.5 });
        expect(validateFestimState(withProduct).issues.some((issue) => issue.code === 'missing-p0-with-product')).toBe(true);

        const valid = createValidState();
        valid.species.push({ id: 2, name: 'He-3', mobile: false });
        valid.reactions.push({
            id: 1,
            kind: 'arrhenius',
            reactants: [1],
            products: [2],
            volumeId: 1,
            k0: 1e-10,
            eK: 0.5,
            p0: 1e10,
            eP: 0.4
        });
        expect(validateFestimState(valid).valid).toBe(true);
    });

    it('validates decay half-lives', () => {
        const state = createValidState();
        state.reactions.push({ id: 1, kind: 'decay', reactants: [1], volumeId: 1, halfLife: 3.888e8 });
        expect(validateFestimState(state).valid).toBe(true);

        const invalid = createValidState();
        invalid.reactions.push({ id: 1, kind: 'decay', reactants: [1], volumeId: 1, halfLife: 0 });
        expect(validateFestimState(invalid).issues.some((issue) => issue.code === 'invalid-half-life')).toBe(true);
    });

    it('validates generic and base reaction rates and arg_to_species', () => {
        const state = createValidState();
        state.species.push({ id: 2, name: 'He-3', mobile: false });
        state.reactions.push({
            id: 1,
            kind: 'generic',
            reactants: [1],
            products: [2],
            volumeId: 1,
            forwardRate: { kind: 'callable', expr: 'k * H', args: ['T'] },
            argToSpecies: { H: 1 }
        });
        expect(validateFestimState(state).valid).toBe(true);

        const base = createValidState();
        base.reactions.push({ id: 1, kind: 'base', reactants: [1], volumeId: 1, reactionRate: 1e10 });
        expect(validateFestimState(base).valid).toBe(true);

        const missing = createValidState();
        missing.reactions.push({ id: 1, kind: 'generic', reactants: [1], volumeId: 1 });
        expect(validateFestimState(missing).issues.some((issue) => issue.code === 'missing-forward-rate')).toBe(true);

        const doubleMap = createValidState();
        doubleMap.species.push({ id: 2, name: 'D', mobile: true });
        doubleMap.reactions.push({ id: 1, kind: 'generic', reactants: [1], volumeId: 1, forwardRate: 1, argToSpecies: { H: 2 } });
        expect(validateFestimState(doubleMap).issues.some((issue) => issue.code === 'double-mapping')).toBe(true);
    });

    it('accepts species-dependent sources and implantation and rejects temperature-dependent heat sources', () => {
        const state = createValidState();
        state.sources.push({
            id: 2,
            kind: 'particle',
            volumeId: 1,
            speciesId: 1,
            value: { kind: 'callable', expr: 'k * H', args: ['T'] },
            speciesDependentValue: { H: 1e20 }
        });
        state.sources.push({ id: 3, kind: 'particle', volumeId: 1, speciesId: 1, implantation: { phi: 1e20, rP: 1e-6, sigma: 1e-7 } });
        expect(validateFestimState(state).valid).toBe(true);

        const heat = createValidState();
        heat.sources.push({ id: 2, kind: 'heat', volumeId: 1, value: { kind: 'callable', expr: 'T', args: ['T'] } });
        expect(validateFestimState(heat).issues.some((issue) => issue.code === 'temperature-dependent-heat-source')).toBe(true);

        const badSigma = createValidState();
        badSigma.sources.push({ id: 2, kind: 'particle', volumeId: 1, speciesId: 1, implantation: { phi: 1e20, rP: 1e-6, sigma: 0 } });
        expect(validateFestimState(badSigma).issues.some((issue) => issue.code === 'invalid-implantation')).toBe(true);
    });

    it('accepts initial conditions with x-only temperature callables', () => {
        const state = createValidState();
        state.initialConditions.push({ id: 1, kind: 'concentration', volumeId: 1, speciesId: 1, value: 1e20 });
        state.initialConditions.push({
            id: 2,
            kind: 'temperature',
            volumeId: 1,
            value: { kind: 'callable', expr: '300.0 + x[0]', args: ['x'] }
        });
        expect(validateFestimState(state).valid).toBe(true);

        const invalid = createValidState();
        invalid.initialConditions.push({ id: 1, kind: 'temperature', volumeId: 1, value: { kind: 'callable', expr: 't', args: ['t'] } });
        expect(validateFestimState(invalid).issues.some((issue) => issue.code === 'invalid-initial-temperature-callable')).toBe(true);
    });

    it('dispatches Sieverts pressure callables over {x, t, T} subsets', () => {
        for (const args of [['x'], ['t'], ['T'], ['x', 't'], ['x', 'T'], ['t', 'T'], ['x', 't', 'T']] as Array<Array<'x' | 't' | 'T'>>) {
            const state = createValidState();
            state.boundaryConditions.push({
                id: 1,
                kind: 'sievert',
                surfaceId: 1,
                speciesId: 1,
                s0: 1e20,
                eS: 0.3,
                pressure: { kind: 'callable', expr: '1e5', args }
            });
            expect(validateFestimState(state).valid).toBe(true);
        }
        const invalid = createValidState();
        invalid.boundaryConditions.push({
            id: 1,
            kind: 'sievert',
            surfaceId: 1,
            speciesId: 1,
            s0: 1e20,
            eS: 0.3,
            pressure: { kind: 'callable', expr: 'y', args: ['y'] as unknown as Array<'x' | 't' | 'T'> }
        });
        expect(validateFestimState(invalid).issues.some((issue) => issue.code === 'unsupported-pressure-callable')).toBe(true);

        const gas = createValidState();
        gas.boundaryConditions.push({
            id: 1,
            kind: 'sievert',
            surfaceId: 1,
            speciesId: 1,
            s0: 1e20,
            eS: 0.3,
            pressure: { kind: 'gasSpecies', name: 'H2' }
        });
        const gasResult = validateFestimState(gas);
        expect(gasResult.issues.some((issue) => issue.code === 'unknown-gas-species')).toBe(true);
        expect(gasResult.issues.some((issue) => issue.code === 'missing-penalty')).toBe(true);
        expect(gasResult.issues.some((issue) => issue.code === 'unsupported-gas-pressure')).toBe(false);
    });

    it('restricts surface gas pressure to time-only callables', () => {
        const state = createValidState();
        state.boundaryConditions.push({
            id: 1,
            kind: 'surface-reaction',
            surfaceId: 1,
            reactantIds: [1],
            gasPressure: { kind: 'callable', expr: '1e5', args: ['t'] },
            kR0: 1e-10,
            eKr: 0.5,
            kD0: 1e-10,
            eKd: 0.5
        });
        expect(validateFestimState(state).valid).toBe(true);

        const invalid = createValidState();
        invalid.boundaryConditions.push({
            id: 1,
            kind: 'surface-reaction',
            surfaceId: 1,
            reactantIds: [1],
            gasPressure: { kind: 'callable', expr: 'x[0]', args: ['x'] },
            kR0: 1e-10,
            eKr: 0.5,
            kD0: 1e-10,
            eKd: 0.5
        });
        expect(validateFestimState(invalid).issues.some((issue) => issue.code === 'unsupported-gas-pressure-callable')).toBe(true);
    });

    it('accepts analytic temperature presets', () => {
        const xt = createValidState();
        xt.temperature = [{ id: 1, kind: 'xt', expr: '300.0 + 10.0 * x[0] + t', args: ['x', 't'] }];
        expect(validateFestimState(xt).valid).toBe(true);

        const conditional = createValidState();
        conditional.temperature = [{ id: 1, kind: 'conditional', expr: 'ufl.conditional(x[0] > 0.01, 400.0, 300.0)', args: ['x'] }];
        expect(validateFestimState(conditional).valid).toBe(true);
    });

    it('requires equal final times for coupled problems', () => {
        const state = createValidState();
        state.materials[0].thermalConductivity = 100;
        state.materials[0].density = 19000;
        state.materials[0].heatCapacity = 134;
        state.coupledProblem.push({ id: 1, heatFinalTime: 10, hydrogenFinalTime: 10 });
        expect(validateFestimState(state).valid).toBe(true);

        const mismatch = createValidState();
        mismatch.materials[0].thermalConductivity = 100;
        mismatch.materials[0].density = 19000;
        mismatch.materials[0].heatCapacity = 134;
        mismatch.coupledProblem.push({ id: 1, heatFinalTime: 10, hydrogenFinalTime: 12 });
        expect(validateFestimState(mismatch).issues.some((issue) => issue.code === 'mismatched-final-time')).toBe(true);
    });

    it('enforces heat-type guards', () => {
        const missing = createValidState();
        missing.heatProblem.push({ id: 1 });
        expect(validateFestimState(missing).issues.some((issue) => issue.code === 'missing-thermal-conductivity')).toBe(true);

        const transient = createValidState();
        transient.materials[0].thermalConductivity = 100;
        transient.heatProblem.push({ id: 1, transient: true });
        expect(validateFestimState(transient).issues.some((issue) => issue.code === 'missing-thermal-properties')).toBe(true);

        const degree = createValidState();
        degree.materials[0].thermalConductivity = { degree: 2 } as unknown as number;
        degree.heatProblem.push({
            id: 1,
            settings: { ...createDefaultFestimSettings(), elementDegree: 2 }
        });
        expect(validateFestimState(degree).issues.some((issue) => issue.code === 'invalid-heat-element-degree')).toBe(true);
    });

    it('accepts the full export suite and custom quantity kwargs', () => {
        const state = createValidState();
        state.exports.push({ id: 2, kind: 'MaximumVolume', speciesId: 1, volumeId: 1, filename: 'max.csv' });
        state.exports.push({ id: 3, kind: 'MinimumVolume', speciesId: 1, volumeId: 1, filename: 'min.csv' });
        state.exports.push({ id: 4, kind: 'SurfaceFlux', speciesId: 1, surfaceId: 1, filename: 'flux.csv' });
        state.exports.push({ id: 5, kind: 'TotalSurface', speciesId: 1, surfaceId: 1, filename: 'total-surface.csv' });
        state.exports.push({ id: 6, kind: 'AverageSurface', speciesId: 1, surfaceId: 1, filename: 'avg-surface.csv' });
        state.exports.push({ id: 7, kind: 'MaximumSurface', speciesId: 1, surfaceId: 1, filename: 'max-surface.csv' });
        state.exports.push({ id: 8, kind: 'MinimumSurface', speciesId: 1, surfaceId: 1, filename: 'min-surface.csv' });
        state.exports.push({
            id: 9,
            kind: 'CustomQuantity',
            expression: 'H * H',
            customArgs: ['H', 'n', 'T', 'D', 'D_H', 'x', 't'],
            filename: 'custom.csv',
            title: 'custom'
        });
        state.exports.push({
            id: 10,
            kind: 'CustomFieldExport',
            expression: 'H',
            customArgs: ['x', 't', 'T'],
            filename: 'custom.vtkhdf',
            format: 'vtkhdf'
        });
        state.exports.push({ id: 11, kind: 'TemperatureExport', filename: 'temperature.vtkhdf', format: 'vtkhdf' });
        state.reactions.push({ id: 1, kind: 'generic', reactants: [1], volumeId: 1, forwardRate: 1 });
        state.exports.push({ id: 12, kind: 'ReactionRateExport', reactionId: 1, direction: 'forward', filename: 'rate.vtkhdf' });
        expect(validateFestimState(state).valid).toBe(true);

        const badArg = createValidState();
        badArg.exports.push({ id: 2, kind: 'CustomQuantity', expression: 'x', customArgs: ['unknownArg'], filename: 'bad.csv' });
        expect(validateFestimState(badArg).issues.some((issue) => issue.code === 'invalid-custom-quantity-arg')).toBe(true);

        const gas = createValidState();
        gas.exports.push({ id: 2, kind: 'GasPressure', filename: 'gas.csv' });
        expect(validateFestimState(gas).issues.some((issue) => issue.code === 'unsupported-gas-pressure-export')).toBe(true);
    });

    it('supports drift and checkpoints, but refuses interfaces, manifolds, and external meshes', () => {
        const soret = createValidState();
        soret.driftTerms.push({ id: 1, kind: 'soret', speciesId: 1, qStar: 0.2, subdomainId: 1 });
        soret.boundaryConditions.push({ id: 1, kind: 'outflow', surfaceId: 1, speciesId: 1 });
        expect(validateFestimState(soret).issues.some((issue) => issue.code === 'unsupported-drift')).toBe(false);
        // Uniform (constant) temperature makes the Soret term inert: warning, not an error.
        expect(validateFestimState(soret).issues.some((issue) => issue.code === 'uniform-temperature')).toBe(true);

        const enclosure = createValidState();
        enclosure.enclosures.push({ id: 1, volumeId: 1 });
        expect(validateFestimState(enclosure).issues.some((issue) => issue.code === 'enclosures-require-discontinuous')).toBe(true);
        expect(validateFestimState(enclosure).issues.some((issue) => issue.code === 'unsupported-enclosure')).toBe(false);

        const iface = createValidState();
        iface.interfaces.push({ id: 1, subdomains: [1, 1] });
        expect(validateFestimState(iface).issues.some((issue) => issue.code === 'invalid-interface-subdomains')).toBe(true);

        const manifold = createValidState();
        manifold.subdomains[0].dim = 1;
        expect(validateFestimState(manifold).issues.some((issue) => issue.code === 'unsupported-manifold')).toBe(true);

        const external = createValidState();
        (external.mesh[0] as unknown as Record<string, unknown>).kind = 'external';
        expect(validateFestimState(external).issues.some((issue) => issue.code === 'unsupported-mesh-kind')).toBe(true);
    });

    it('accepts XDMF and DOLFINx meshes with tag-name toggles', () => {
        const xdmf = createValidState();
        xdmf.mesh = [
            {
                id: 1,
                kind: 'xdmf',
                volumeFile: 'mesh.xdmf',
                facetFile: 'mesh.xdmf',
                meshName: 'mesh',
                volumeMeshtagsName: 'mesh_tags',
                surfaceMeshtagsName: 'mesh_tags',
                coordinateSystem: 'cylindrical',
                meshDimension: 2
            }
        ];
        xdmf.subdomains = [
            { id: 1, kind: 'volume', materialId: 1 },
            { id: 1, kind: 'surface' }
        ];
        expect(validateFestimState(xdmf).valid).toBe(true);

        const missing = createValidState();
        (missing.mesh[0] as unknown as Record<string, unknown>).kind = 'xdmf';
        expect(validateFestimState(missing).issues.some((issue) => issue.code === 'missing-xdmf-file')).toBe(true);

        const dolfinx = createValidState();
        dolfinx.mesh = [{ id: 1, kind: 'dolfinx', dolfinxMesh: 'dolfinx_mesh', coordinateSystem: 'cartesian', meshDimension: 2 }];
        dolfinx.subdomains = [
            { id: 1, kind: 'volume', materialId: 1 },
            { id: 2, kind: 'surface', locator: { kind: 'isclose', value: 0 } }
        ];
        expect(validateFestimState(dolfinx).valid).toBe(true);
    });

    it('enforces coordinate dimension rules for every mesh kind', () => {
        const spherical3d = createValidState();
        spherical3d.mesh = [
            { id: 1, kind: 'xdmf', volumeFile: 'v.xdmf', facetFile: 'f.xdmf', coordinateSystem: 'spherical', meshDimension: 3 }
        ];
        expect(validateFestimState(spherical3d).issues.some((issue) => issue.code === 'invalid-coordinate-system')).toBe(true);

        const cylindrical3d = createValidState();
        cylindrical3d.mesh = [{ id: 1, kind: 'dolfinx', dolfinxMesh: 'm', coordinateSystem: 'cylindrical', meshDimension: 3 }];
        expect(validateFestimState(cylindrical3d).issues.some((issue) => issue.code === 'invalid-coordinate-system')).toBe(true);

        const spherical1d = createValidState();
        spherical1d.mesh[0].coordinateSystem = 'spherical';
        expect(validateFestimState(spherical1d).valid).toBe(true);
    });

    it('accepts disconnected blocks with a gap-coupling warning', () => {
        const state = createValidState();
        state.mesh = [
            {
                id: 1,
                kind: 'mesh1d',
                blocks: [
                    [0, 0.005, 0.01],
                    [0.012, 0.016, 0.02]
                ],
                coordinateSystem: 'cartesian'
            }
        ];
        state.subdomains = [
            { id: 1, kind: 'volume', borders: [0, 0.01], materialId: 1 },
            { id: 2, kind: 'volume', borders: [0.012, 0.02], materialId: 1 },
            { id: 1, kind: 'surface', x: 0 },
            { id: 2, kind: 'surface', x: 0.02 }
        ];
        const result = validateFestimState(state);
        expect(result.issues.some((issue) => issue.code === 'disconnected-blocks-uncoupled')).toBe(true);
        expect(result.valid).toBe(true);

        const overlapping = createValidState();
        overlapping.mesh = [
            {
                id: 1,
                kind: 'mesh1d',
                blocks: [
                    [0, 0.01],
                    [0.005, 0.02]
                ],
                coordinateSystem: 'cartesian'
            }
        ];
        overlapping.subdomains = [{ id: 1, kind: 'volume', borders: [0, 0.02], materialId: 1 }];
        expect(validateFestimState(overlapping).issues.some((issue) => issue.code === 'blocks-overlap')).toBe(true);
    });

    it('validates locators and the single no-locator fallback', () => {
        const valid = createValidState();
        valid.mesh = [{ id: 1, kind: 'dolfinx', dolfinxMesh: 'm', coordinateSystem: 'cartesian', meshDimension: 1 }];
        valid.subdomains = [
            { id: 1, kind: 'volume', materialId: 1, locator: { kind: 'x-le', value: 0.01 } },
            { id: 2, kind: 'volume', materialId: 1, locator: { kind: 'x-between', min: 0.01, max: 0.02 } },
            { id: 1, kind: 'surface', locator: { kind: 'isclose', value: 0 } }
        ];
        expect(validateFestimState(valid).valid).toBe(true);

        const bad = createValidState();
        bad.mesh = [{ id: 1, kind: 'dolfinx', dolfinxMesh: 'm', coordinateSystem: 'cartesian' }];
        bad.subdomains = [{ id: 1, kind: 'volume', materialId: 1, locator: { kind: 'x-between', min: 0.02, max: 0.01 } }];
        expect(validateFestimState(bad).issues.some((issue) => issue.code === 'invalid-locator')).toBe(true);

        const severalBare = createValidState();
        severalBare.mesh = [{ id: 1, kind: 'dolfinx', dolfinxMesh: 'm', coordinateSystem: 'cartesian' }];
        severalBare.subdomains = [
            { id: 1, kind: 'volume', materialId: 1 },
            { id: 2, kind: 'volume', materialId: 1 }
        ];
        expect(validateFestimState(severalBare).issues.some((issue) => issue.code === 'missing-locator')).toBe(true);
    });

    it('assigns region-link ids deterministically in sorted order', () => {
        expect(assignRegionLinkIds(['clad.outer', 'fuel_pin'])).toEqual([
            { selector: 'clad.outer', id: 1, kind: 'volume' },
            { selector: 'fuel_pin', id: 2, kind: 'volume' }
        ]);

        const state = createValidState();
        state.regionLinks = [
            { selector: 'b_selector', id: 2, kind: 'volume' },
            { selector: 'a_selector', id: 1, kind: 'volume' }
        ];
        expect(validateFestimState(state).issues.some((issue) => issue.code === 'unsorted-region-links')).toBe(true);

        const duplicate = createValidState();
        duplicate.regionLinks = [
            { selector: 'a', id: 1, kind: 'volume' },
            { selector: 'a', id: 2, kind: 'volume' }
        ];
        expect(validateFestimState(duplicate).issues.some((issue) => issue.code === 'duplicate-region-link')).toBe(true);
    });

    it('validates drift terms with uniform and zero-velocity warnings', () => {
        const outflow = { id: 2, kind: 'outflow' as const, surfaceId: 1, speciesId: 1 };

        const soret = createValidState();
        soret.temperature = [{ id: 1, kind: 'xt', expr: '300.0 + 10.0 * x[0]', args: ['x'] }];
        soret.driftTerms.push({ id: 1, kind: 'soret', speciesId: 1, qStar: 0.2, subdomainId: 1 });
        soret.boundaryConditions.push(outflow);
        expect(validateFestimState(soret).valid).toBe(true);

        const missingOutflow = createValidState();
        missingOutflow.driftTerms.push({ id: 1, kind: 'soret', speciesId: 1, qStar: 0.2, subdomainId: 1 });
        expect(validateFestimState(missingOutflow).issues.some((issue) => issue.code === 'missing-outflow')).toBe(true);

        const zeroQ = createValidState();
        zeroQ.driftTerms.push({ id: 1, kind: 'soret', speciesId: 1, qStar: 0, subdomainId: 1 });
        zeroQ.boundaryConditions.push(outflow);
        expect(validateFestimState(zeroQ).issues.some((issue) => issue.code === 'zero-velocity')).toBe(true);

        const uniformPhi = createValidState();
        uniformPhi.driftTerms.push({ id: 1, kind: 'electromigration', speciesId: 1, charge: 1, potential: 5, subdomainId: 1 });
        uniformPhi.boundaryConditions.push(outflow);
        expect(validateFestimState(uniformPhi).issues.some((issue) => issue.code === 'uniform-potential')).toBe(true);

        const legacy = createValidState();
        (legacy as unknown as Record<string, unknown>).advectionTerms = [
            { id: 1, kind: 'advection', speciesId: 1, subdomainId: 1, velocity: { kind: 'callable-t', expr: 'field', args: ['t'] } }
        ];
        expect(validateFestimState(legacy).issues.some((issue) => issue.code === 'deprecated-advection-terms')).toBe(true);
    });

    it('guards advection velocities to callable(t) and warns on high Peclet', () => {
        const xBearing = createValidState();
        xBearing.driftTerms.push({
            id: 1,
            kind: 'advection',
            speciesId: 1,
            subdomainId: 1,
            velocity: { kind: 'callable', expr: 'x[0]', args: ['x', 't'] }
        });
        xBearing.boundaryConditions.push({ id: 1, kind: 'outflow', surfaceId: 1, speciesId: 1 });
        expect(validateFestimState(xBearing).issues.some((issue) => issue.code === 'invalid-callable')).toBe(true);

        const pe = createValidState();
        pe.materials[0].d0 = 1e-10;
        pe.mesh[0].vertices = [0, 0.02];
        pe.driftTerms.push({
            id: 1,
            kind: 'advection',
            speciesId: 1,
            subdomainId: 1,
            velocity: { kind: 'callable-t', expr: 'field', args: ['t'] },
            velocityMagnitude: 1
        });
        pe.boundaryConditions.push({ id: 1, kind: 'outflow', surfaceId: 1, speciesId: 1 });
        expect(validateFestimState(pe).issues.some((issue) => issue.code === 'high-peclet')).toBe(true);
    });

    it('validates checkpoint imports and log levels', () => {
        const restart = createValidState();
        restart.initialConditions.push({
            id: 1,
            kind: 'concentration',
            volumeId: 1,
            speciesId: 1,
            checkpoint: { filename: 'state.h5', name: 'H', timestamp: 10, backend: 'h5py', family: 'P', order: 1, meshId: 1 }
        });
        expect(validateFestimState(restart).valid).toBe(true);

        const viz = createValidState();
        viz.temperature = [
            {
                id: 1,
                kind: 'checkpoint',
                file: 'field.vtkhdf',
                checkpointName: 'f',
                checkpointTimestamp: 0,
                checkpointBackend: 'adios2',
                checkpointFamily: 'P',
                checkpointOrder: 1,
                checkpointMeshId: 1
            }
        ];
        expect(validateFestimState(viz).issues.some((issue) => issue.code === 'viz-checkpoint-refused')).toBe(true);

        const backend = createValidState();
        backend.initialConditions.push({ id: 1, kind: 'concentration', checkpoint: { filename: 'state.bp', backend: 'vtx' as 'adios2' } });
        expect(validateFestimState(backend).issues.some((issue) => issue.code === 'invalid-checkpoint-backend')).toBe(true);

        const log = createValidState();
        (log.settings as unknown as Record<string, unknown>).logLevel = 'DEBUG';
        expect(validateFestimState(log).valid).toBe(true);
        (log.settings as unknown as Record<string, unknown>).logLevel = 'VERBOSE';
        expect(validateFestimState(log).issues.some((issue) => issue.code === 'invalid-log-level')).toBe(true);
    });

    it('validates enclosures with a discontinuous problem and gas species', () => {
        const state = createValidState();
        state.problemKind = 'discontinuous';
        state.gasSpecies = [{ id: 1, name: 'H2', initialPressure: 1e5 }];
        state.enclosures = [
            {
                id: 1,
                name: 'plenum',
                volume: 1e-3,
                speciesIds: [1],
                temperature: 500,
                gasConstant: 'k_B_SI',
                openings: [{ kind: 'pump', pumpingSpeed: 1e-4 }]
            }
        ];
        expect(validateFestimState(state).valid).toBe(true);

        const badVolume = createValidState();
        badVolume.problemKind = 'discontinuous';
        badVolume.gasSpecies = [{ id: 1, name: 'H2' }];
        badVolume.enclosures = [{ id: 1, volume: 0, speciesIds: [1], temperature: 500, openings: [{ kind: 'pump', pumpingSpeed: 1e-4 }] }];
        expect(validateFestimState(badVolume).issues.some((issue) => issue.code === 'invalid-enclosure-volume')).toBe(true);

        const noSpecies = createValidState();
        noSpecies.problemKind = 'discontinuous';
        noSpecies.enclosures = [{ id: 1, volume: 1e-3, temperature: 500, openings: [{ kind: 'pump', pumpingSpeed: 1e-4 }] }];
        expect(validateFestimState(noSpecies).issues.some((issue) => issue.code === 'missing-gas-species')).toBe(true);
    });

    it('gates enclosures behind the discontinuous problem and the runtime capability probe', () => {
        const continuous = createValidState();
        continuous.gasSpecies = [{ id: 1, name: 'H2' }];
        continuous.enclosures = [
            { id: 1, volume: 1e-3, speciesIds: [1], temperature: 500, openings: [{ kind: 'pump', pumpingSpeed: 1e-4 }] }
        ];
        continuous.settings.transient = true;
        expect(validateFestimState(continuous).issues.some((issue) => issue.code === 'enclosures-require-discontinuous')).toBe(true);

        const probe = createValidState();
        probe.problemKind = 'discontinuous';
        probe.runtimeCapabilities = { hasRealFunctionSpace: false };
        probe.gasSpecies = [{ id: 1, name: 'H2' }];
        probe.enclosures = [{ id: 1, volume: 1e-3, speciesIds: [1], temperature: 500, openings: [{ kind: 'pump', pumpingSpeed: 1e-4 }] }];
        expect(validateFestimState(probe).issues.some((issue) => issue.code === 'dolfinx-enclosure-unsupported')).toBe(true);
    });

    it('checks enclosure contact surfaces and area measurability', () => {
        const state = createValidState();
        state.problemKind = 'discontinuous';
        state.settings.transient = true;
        state.gasSpecies = [{ id: 1, name: 'H2' }];
        state.enclosures = [
            { id: 1, volume: 1e-3, speciesIds: [1], temperature: 500, surfaceIds: [99], openings: [{ kind: 'pump', pumpingSpeed: 1e-4 }] }
        ];
        expect(validateFestimState(state).issues.some((issue) => issue.code === 'unknown-contact-surface')).toBe(true);

        const listForm = createValidState();
        listForm.problemKind = 'discontinuous';
        listForm.settings.transient = true;
        listForm.gasSpecies = [{ id: 1, name: 'H2' }];
        listForm.enclosures = [
            { id: 1, volume: 1e-3, speciesIds: [1], temperature: 500, surfaceIds: [1], openings: [{ kind: 'pump', pumpingSpeed: 1e-4 }] }
        ];
        expect(validateFestimState(listForm).issues.some((issue) => issue.code === 'missing-surface-areas')).toBe(true);

        const dictForm = createValidState();
        dictForm.problemKind = 'discontinuous';
        dictForm.settings.transient = true;
        dictForm.gasSpecies = [{ id: 1, name: 'H2' }];
        dictForm.enclosures = [
            {
                id: 1,
                volume: 1e-3,
                speciesIds: [1],
                temperature: 500,
                surfaces: [{ surfaceId: 1, area: 1e-4 }],
                openings: [{ kind: 'pump', pumpingSpeed: 1e-4 }]
            }
        ];
        expect(validateFestimState(dictForm).valid).toBe(true);
    });

    it('enforces steady-determined pressures and enclosure connections', () => {
        const loneFlow = createValidState();
        loneFlow.problemKind = 'discontinuous';
        loneFlow.settings.transient = false;
        loneFlow.gasSpecies = [{ id: 1, name: 'H2' }];
        loneFlow.enclosures = [
            { id: 1, volume: 1e-3, speciesIds: [1], temperature: 500, openings: [{ kind: 'prescribed-flow-rate', flowRate: 1e18 }] }
        ];
        expect(validateFestimState(loneFlow).issues.some((issue) => issue.code === 'undetermined-pressure')).toBe(true);

        const pumpDetermined = createValidState();
        pumpDetermined.problemKind = 'discontinuous';
        pumpDetermined.settings.transient = false;
        pumpDetermined.gasSpecies = [{ id: 1, name: 'H2' }];
        pumpDetermined.enclosures = [
            { id: 1, volume: 1e-3, speciesIds: [1], temperature: 500, openings: [{ kind: 'pump', pumpingSpeed: 1e-4 }] }
        ];
        expect(validateFestimState(pumpDetermined).valid).toBe(true);

        const badConnection = createValidState();
        badConnection.problemKind = 'discontinuous';
        badConnection.settings.transient = true;
        badConnection.gasSpecies = [{ id: 1, name: 'H2' }];
        badConnection.enclosures = [
            {
                id: 1,
                volume: 1e-3,
                speciesIds: [1],
                temperature: 500,
                openings: [{ kind: 'enclosure-connection', conductance: 1e-4, speciesIds: [1] }]
            }
        ];
        expect(validateFestimState(badConnection).issues.some((issue) => issue.code === 'invalid-enclosure-connection')).toBe(true);
    });

    it('requires weak enforcement with a penalty for gas-coupled Henry and Sieverts pressures', () => {
        const coupled = createValidState();
        coupled.problemKind = 'discontinuous';
        coupled.settings.transient = true;
        coupled.gasSpecies = [{ id: 1, name: 'H2' }];
        coupled.enclosures = [
            {
                id: 1,
                volume: 1e-3,
                speciesIds: [1],
                temperature: 500,
                surfaces: [{ surfaceId: 1, area: 1e-4 }],
                openings: [{ kind: 'pump', pumpingSpeed: 1e-4 }]
            }
        ];
        coupled.boundaryConditions.push({
            id: 1,
            kind: 'sievert',
            surfaceId: 1,
            speciesId: 1,
            s0: 1e20,
            eS: 0.3,
            pressure: { kind: 'gasSpecies', speciesId: 1 },
            enforceWeakly: true,
            penalty: 100
        });
        expect(validateFestimState(coupled).valid).toBe(true);

        const strong = createValidState();
        strong.problemKind = 'discontinuous';
        strong.settings.transient = true;
        strong.gasSpecies = [{ id: 1, name: 'H2' }];
        strong.enclosures = [
            {
                id: 1,
                volume: 1e-3,
                speciesIds: [1],
                temperature: 500,
                surfaces: [{ surfaceId: 1, area: 1e-4 }],
                openings: [{ kind: 'pump', pumpingSpeed: 1e-4 }]
            }
        ];
        strong.boundaryConditions.push({
            id: 1,
            kind: 'sievert',
            surfaceId: 1,
            speciesId: 1,
            s0: 1e20,
            eS: 0.3,
            pressure: { kind: 'gasSpecies', speciesId: 1 }
        });
        expect(validateFestimState(strong).issues.some((issue) => issue.code === 'missing-penalty')).toBe(true);

        const surface = createValidState();
        surface.problemKind = 'discontinuous';
        surface.settings.transient = true;
        surface.gasSpecies = [{ id: 1, name: 'H2' }];
        surface.enclosures = [
            {
                id: 1,
                volume: 1e-3,
                speciesIds: [1],
                temperature: 500,
                surfaces: [{ surfaceId: 1, area: 1e-4 }],
                openings: [{ kind: 'pump', pumpingSpeed: 1e-4 }]
            }
        ];
        surface.boundaryConditions.push({
            id: 1,
            kind: 'surface-reaction',
            surfaceId: 1,
            reactantIds: [1],
            gasPressure: { kind: 'gasSpecies', speciesId: 1 },
            kR0: 1e-10,
            eKr: 0.5,
            kD0: 1e-10,
            eKd: 0.5
        });
        expect(validateFestimState(surface).valid).toBe(true);
    });

    it('refuses space-dependent enclosed scalars and checks gas-constant and repeated species', () => {
        const spatial = createValidState();
        spatial.problemKind = 'discontinuous';
        spatial.settings.transient = true;
        spatial.gasSpecies = [{ id: 1, name: 'H2' }];
        spatial.enclosures = [
            {
                id: 1,
                volume: 1e-3,
                speciesIds: [1],
                temperature: { kind: 'callable', expr: 'x[0]', args: ['x'] },
                openings: [{ kind: 'pump', pumpingSpeed: 1e-4 }]
            }
        ];
        expect(validateFestimState(spatial).issues.some((issue) => issue.code === 'enclosed-value-space-time')).toBe(true);

        const repeated = createValidState();
        repeated.problemKind = 'discontinuous';
        repeated.settings.transient = true;
        repeated.gasSpecies = [{ id: 1, name: 'H2' }];
        repeated.enclosures = [
            { id: 1, volume: 1e-3, speciesIds: [1], temperature: 500, openings: [{ kind: 'pump', pumpingSpeed: 1e-4 }] },
            { id: 2, volume: 1e-3, speciesIds: [1], temperature: 500, openings: [{ kind: 'pump', pumpingSpeed: 1e-4 }] }
        ];
        expect(validateFestimState(repeated).issues.some((issue) => issue.code === 'gas-species-shared')).toBe(true);
    });
});
