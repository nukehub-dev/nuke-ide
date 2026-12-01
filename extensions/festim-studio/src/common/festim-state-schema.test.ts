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
    FESTIM_MAX_MPI_PROCESSES,
    FESTIM_MAX_RUN_DERIVED_SERIES,
    FESTIM_MAX_RUN_HISTORY,
    FESTIM_PETSC_PRESETS,
    FESTIM_STATE_SCHEMA_VERSION,
    assignRegionLinkIds,
    createDefaultFestimState,
    createDefaultFestimSettings,
    festimPetscPresetOptions,
    isAdaptiveFestimStepsize,
    matchFestimPetscPreset,
    mergeFestimMilestones,
    normalizeElementImmobile,
    normalizeFestimHosts,
    normalizeFestimMilestones,
    normalizeFestimRunConfig,
    supportsFestimMilestones,
    validateFestimState
} from './festim-state-schema';
import type { FestimCheckpointImport, FestimRunHistoryEntry } from './festim-state-schema';
import { normalizeProjectFile } from './festim-state-migration';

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

/** Build a minimal valid populated 1D discontinuous case (species restricted to the single volume). */
function createValidDiscontinuousState() {
    const state = createValidState();
    state.problemKind = 'discontinuous';
    state.species[0].subdomains = [1];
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
        expect(state.settings.exportTimeAtol).toBe(0);
        expect(state.settings.exportTimeRtol).toBe(1e-5);
        expect(state.settings.stepsize.milestoneTolerance).toBe(1e-5);
        expect(state.run).toEqual({ processes: 1 });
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

    it('curates PETSc presets that match the validated passthrough', () => {
        expect(FESTIM_PETSC_PRESETS.default.options).toEqual(FESTIM_DEFAULT_PETSC_OPTIONS);
        expect(FESTIM_PETSC_PRESETS['3d-amg'].options['pc_type']).toBe('gamg');
        expect(FESTIM_PETSC_PRESETS['coupled-fieldsplit'].options['pc_type']).toBe('fieldsplit');
        for (const preset of Object.values(FESTIM_PETSC_PRESETS)) {
            for (const key of ['snes_atol', 'snes_rtol', 'snes_max_it']) {
                expect(preset.options[key]).toBe(undefined);
            }
            for (const value of Object.values(preset.options)) {
                expect(['string', 'number', 'boolean']).toContain(typeof value);
            }
        }
        const options = festimPetscPresetOptions('3d-amg');
        expect(options).toEqual(FESTIM_PETSC_PRESETS['3d-amg'].options);
        options['pc_type'] = 'lu';
        expect(FESTIM_PETSC_PRESETS['3d-amg'].options['pc_type']).toBe('gamg');
    });

    it('recognizes curated presets and custom PETSc options', () => {
        expect(matchFestimPetscPreset(FESTIM_DEFAULT_PETSC_OPTIONS)).toBe('default');
        expect(matchFestimPetscPreset(FESTIM_PETSC_PRESETS['3d-amg'].options)).toBe('3d-amg');
        expect(matchFestimPetscPreset(FESTIM_PETSC_PRESETS['coupled-fieldsplit'].options)).toBe('coupled-fieldsplit');
        expect(matchFestimPetscPreset({ ksp_type: 'gmres' })).toBe('custom');
        expect(matchFestimPetscPreset(undefined)).toBe('custom');
    });

    it('accepts every preset through state validation', () => {
        for (const preset of Object.values(FESTIM_PETSC_PRESETS)) {
            const state = createValidState();
            state.settings.petscOptions = festimPetscPresetOptions(preset.id);
            const issues = validateFestimState(state).issues;
            expect(issues.filter((issue) => issue.category === 'settings' && issue.code === 'invalid-petsc-options')).toEqual([]);
            expect(issues.filter((issue) => issue.code === 'snes-option-from-settings')).toEqual([]);
        }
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

    it('validates export-time and milestone tolerances', () => {
        const ok = createValidState();
        expect(validateFestimState(ok).valid).toBe(true);

        const negativeAtol = createValidState();
        negativeAtol.settings.exportTimeAtol = -1;
        expect(validateFestimState(negativeAtol).issues.some((issue) => issue.code === 'invalid-export-time-atol')).toBe(true);

        const nanRtol = createValidState();
        nanRtol.settings.exportTimeRtol = Number.NaN;
        expect(validateFestimState(nanRtol).issues.some((issue) => issue.code === 'invalid-export-time-rtol')).toBe(true);

        const zeroMilestone = createValidState();
        zeroMilestone.settings.stepsize.milestoneTolerance = 0;
        expect(validateFestimState(zeroMilestone).issues.some((issue) => issue.code === 'invalid-milestone-tolerance')).toBe(true);

        const negativeMilestone = createValidState();
        negativeMilestone.settings.stepsize.milestoneTolerance = -1e-5;
        expect(validateFestimState(negativeMilestone).issues.some((issue) => issue.code === 'invalid-milestone-tolerance')).toBe(true);
    });

    it('accepts callable atol/rtol and rejects x/T references', () => {
        const callable = createValidState();
        callable.settings.atol = { kind: 'tCallable', expr: '1e10 if t < 100 else 1e8' };
        callable.settings.rtol = { kind: 'tCallable', expr: '1e-10' };
        expect(validateFestimState(callable).valid).toBe(true);

        const spatial = createValidState();
        spatial.settings.atol = { kind: 'tCallable', expr: '1e10 * x[0]' };
        const spatialResult = validateFestimState(spatial);
        expect(spatialResult.valid).toBe(false);
        expect(spatialResult.issues.some((issue) => issue.code === 'invalid-atol')).toBe(true);

        const thermal = createValidState();
        thermal.settings.rtol = { kind: 'tCallable', expr: '1e-10 + T' };
        const thermalResult = validateFestimState(thermal);
        expect(thermalResult.valid).toBe(false);
        expect(thermalResult.issues.some((issue) => issue.code === 'invalid-rtol')).toBe(true);

        const empty = createValidState();
        empty.settings.atol = { kind: 'tCallable', expr: '   ' };
        expect(validateFestimState(empty).issues.some((issue) => issue.code === 'invalid-atol')).toBe(true);
    });

    it('validates the full adaptive stepsize controller', () => {
        const valid = createValidState();
        valid.settings.stepsize = {
            initialValue: 0.5,
            growthFactor: 1.2,
            cutbackFactor: 0.5,
            targetNbIterations: 4,
            maxStepsize: 10,
            milestones: [1, 10],
            milestoneTolerance: 1e-6
        };
        expect(validateFestimState(valid).valid).toBe(true);

        const badGrowth = createValidState();
        badGrowth.settings.stepsize = { initialValue: 0.5, growthFactor: 1, cutbackFactor: 0.5 };
        expect(validateFestimState(badGrowth).issues.some((issue) => issue.code === 'invalid-stepsize-growth')).toBe(true);

        const badCutback = createValidState();
        badCutback.settings.stepsize = { initialValue: 0.5, growthFactor: 1.2, cutbackFactor: 1 };
        expect(validateFestimState(badCutback).issues.some((issue) => issue.code === 'invalid-stepsize-cutback')).toBe(true);

        const badTarget = createValidState();
        badTarget.settings.stepsize = { initialValue: 0.5, targetNbIterations: 0 };
        expect(validateFestimState(badTarget).issues.some((issue) => issue.code === 'invalid-stepsize-target')).toBe(true);

        const maxBelowInitial = createValidState();
        maxBelowInitial.settings.stepsize = { initialValue: 1, maxStepsize: 0.5 };
        expect(validateFestimState(maxBelowInitial).issues.some((issue) => issue.code === 'stepsize.max-below-initial')).toBe(true);

        const callableMax = createValidState();
        callableMax.settings.stepsize = { initialValue: 1, maxStepsize: { kind: 'tCallable', expr: '10 if t > 1 else 1' } };
        expect(validateFestimState(callableMax).valid).toBe(true);

        const badCallableMax = createValidState();
        badCallableMax.settings.stepsize = { initialValue: 1, maxStepsize: { kind: 'tCallable', expr: '10 * x[0]' } };
        expect(validateFestimState(badCallableMax).issues.some((issue) => issue.code === 'invalid-stepsize-max')).toBe(true);
    });

    it('validates milestones, near-overlap, and the adaptive requirement', () => {
        const milestones = createValidState();
        milestones.settings.stepsize = {
            initialValue: 0.5,
            growthFactor: 1.2,
            cutbackFactor: 0.5,
            milestones: [100, 10, 10]
        };
        const milestoneIssues = validateFestimState(milestones).issues;
        expect(milestoneIssues.some((issue) => issue.code === 'stepsize.milestone-duplicate')).toBe(true);

        const nearOverlap = createValidState();
        nearOverlap.settings.stepsize = {
            initialValue: 0.5,
            growthFactor: 1.2,
            cutbackFactor: 0.5,
            milestones: [10, 10.000005]
        };
        expect(validateFestimState(nearOverlap).issues.some((issue) => issue.code === 'stepsize.milestone-overlap')).toBe(true);

        const nonAdaptive = createValidState();
        nonAdaptive.settings.stepsize = { initialValue: 0.5, milestones: [10] };
        expect(validateFestimState(nonAdaptive).issues.some((issue) => issue.code === 'stepsize.milestones-not-adaptive')).toBe(true);

        const negative = createValidState();
        negative.settings.stepsize = { initialValue: 0.5, growthFactor: 1.2, cutbackFactor: 0.5, milestones: [-1] };
        expect(validateFestimState(negative).issues.some((issue) => issue.code === 'invalid-stepsize-milestones')).toBe(true);
    });

    it('normalizes milestones and merges adaptive export times without duplicates', () => {
        const stepsize = { initialValue: 0.5, growthFactor: 1.2, cutbackFactor: 0.5, milestones: [100, 10, 10] };
        expect(normalizeFestimMilestones([10, 0, -1, Number.NaN, 10, 1])).toEqual([1, 10]);
        expect(mergeFestimMilestones(stepsize, [{ times: [1, 10, 1000] }, { times: [1000] }])).toEqual([1, 10, 100, 1000]);

        const nonAdaptive = { initialValue: 0.5, milestones: [100, 10] };
        expect(mergeFestimMilestones(nonAdaptive, [{ times: [1] }])).toEqual([10, 100]);
        expect(isAdaptiveFestimStepsize(stepsize)).toBe(true);
        expect(isAdaptiveFestimStepsize({ initialValue: 0.5 })).toBe(false);
        expect(supportsFestimMilestones(stepsize)).toBe(true);
        expect(supportsFestimMilestones({ initialValue: 0.5, growthFactor: 1.2 })).toBe(false);
    });

    it('normalizes and validates the project run configuration', () => {
        expect(normalizeFestimRunConfig(undefined)).toEqual({ processes: 1 });
        expect(normalizeFestimRunConfig({ processes: 0 })).toEqual({ processes: 1 });
        expect(normalizeFestimRunConfig({ processes: 999 })).toEqual({ processes: FESTIM_MAX_MPI_PROCESSES });
        expect(normalizeFestimRunConfig({ processes: 4, hosts: [' a ', 'a', '', 'b'] })).toEqual({ processes: 4, hosts: ['a', 'b'] });
        expect(normalizeFestimHosts(['a', ' a ', 'b'])).toEqual(['a', 'b']);

        const ok = createDefaultFestimState();
        ok.run = { processes: 2, hosts: ['node1', 'node2'] };
        expect(validateFestimState(ok).valid).toBe(true);

        const badProcesses = createDefaultFestimState();
        badProcesses.run = { processes: FESTIM_MAX_MPI_PROCESSES + 1 };
        const processesResult = validateFestimState(badProcesses);
        expect(processesResult.issues.some((issue) => issue.code === 'invalid-run-processes')).toBe(true);

        const badHosts = createDefaultFestimState();
        badHosts.run = { processes: 2, hosts: ['node1', ' node1 '] };
        const hostsResult = validateFestimState(badHosts);
        expect(hostsResult.issues.filter((issue) => issue.code === 'invalid-run-hosts').length).toBeGreaterThan(0);

        const badShape = createDefaultFestimState();
        (badShape as unknown as Record<string, unknown>).run = 'parallel';
        expect(validateFestimState(badShape).issues.some((issue) => issue.code === 'invalid-run-config')).toBe(true);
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
        cylindrical.exports = [{ id: 1, kind: 'SurfaceFlux', speciesId: 1, surfaceId: 1, filename: 'flux.csv' }];
        expect(validateFestimState(cylindrical).valid).toBe(true);
    });

    it('validates display-unit preferences without touching canonical values', () => {
        const state = createValidState();
        expect(state.displayUnits).toBeUndefined();
        state.displayUnits = { length: 'mm', concentration: 'mol/m3', energy: 'J', pressure: 'bar', time: 'h' };
        expect(validateFestimState(state).valid).toBe(true);
        expect(state.mesh[0].vertices?.[1]).toBe(0.01);

        const invalidLength = createValidState();
        (invalidLength as unknown as Record<string, unknown>).displayUnits = { length: 'inch' };
        const invalidLengthResult = validateFestimState(invalidLength);
        expect(invalidLengthResult.valid).toBe(false);
        expect(invalidLengthResult.issues.some((issue) => issue.code === 'invalid-display-units')).toBe(true);
        expect(invalidLengthResult.issues.some((issue) => issue.path === 'displayUnits.length')).toBe(true);

        const invalidEnergy = createValidState();
        (invalidEnergy as unknown as Record<string, unknown>).displayUnits = { energy: 'BTU' };
        expect(validateFestimState(invalidEnergy).issues.some((issue) => issue.code === 'invalid-display-units')).toBe(true);

        const invalidShape = createValidState();
        (invalidShape as unknown as Record<string, unknown>).displayUnits = 'mm';
        expect(validateFestimState(invalidShape).issues.some((issue) => issue.code === 'invalid-display-units')).toBe(true);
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

    it('accepts a steady heat-only case with thermal-only materials', () => {
        const state = createValidState();
        state.settings.transient = false;
        state.settings.finalTime = undefined;
        state.species = [];
        state.temperature = [];
        state.sources = [{ id: 1, kind: 'heat', volumeId: 1, value: 1e6 }];
        state.boundaryConditions = [{ id: 1, kind: 'fixed-temperature', surfaceId: 1, value: 500 }];
        state.materials = [{ id: 1, name: 'W', thermalConductivity: 100 }];
        state.heatProblem.push({ id: 1 });
        state.exports = [{ id: 1, kind: 'TemperatureExport', filename: 'temperature.vtkhdf' }];
        expect(validateFestimState(state).valid).toBe(true);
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

    it('supports GasPressure exports once an enclosure exists and mirrors the filename finding', () => {
        const gas = createValidDiscontinuousState();
        gas.enclosures.push({
            id: 1,
            volume: 1e-6,
            species: [{ id: 1, name: 'H2' }],
            temperature: 500,
            surfaces: [{ surfaceId: 1, area: 1e-2 }]
        });
        gas.exports.push({ id: 2, kind: 'GasPressure', name: 'H2', filename: 'gas_pressure.csv' });
        expect(validateFestimState(gas).valid).toBe(true);

        gas.exports[1].filename = 'gas_pressure.vtkhdf';
        expect(validateFestimState(gas).issues.some((issue) => issue.code === 'exports.gas-pressure-filename')).toBe(true);
        gas.exports[1].filename = 'gas_pressure.csv';
        (gas.exports[1] as unknown as { field?: string }).field = 'D2';
        expect(validateFestimState(gas).issues.some((issue) => issue.code === 'exports.gas-pressure-field')).toBe(true);
    });

    it('supports drift and checkpoints, and gates discontinuous sections on the problem family', () => {
        const soret = createValidState();
        soret.driftTerms.push({ id: 1, kind: 'soret', speciesId: 1, qStar: 0.2, subdomainId: 1 });
        soret.boundaryConditions.push({ id: 1, kind: 'outflow', surfaceId: 1, speciesId: 1 });
        expect(validateFestimState(soret).issues.some((issue) => issue.code === 'unsupported-drift')).toBe(false);
        // Uniform (constant) temperature makes the Soret term inert: warning, not an error.
        expect(validateFestimState(soret).issues.some((issue) => issue.code === 'uniform-temperature')).toBe(true);

        const enclosure = createValidState();
        enclosure.enclosures.push({ id: 1, volumeId: 1 });
        expect(validateFestimState(enclosure).issues.some((issue) => issue.code === 'enclosures.requires-discontinuous')).toBe(true);
        expect(validateFestimState(enclosure).issues.some((issue) => issue.code === 'unsupported-enclosure')).toBe(false);

        const iface = createValidState();
        iface.interfaces.push({ id: 1, subdomains: [1, 1] });
        expect(validateFestimState(iface).issues.some((issue) => issue.code === 'invalid-interface-subdomains')).toBe(true);

        const manifold = createValidState();
        manifold.subdomains[0].dim = 1;
        expect(validateFestimState(manifold).issues.some((issue) => issue.code === 'subdomains.manifold-requires-discontinuous')).toBe(
            true
        );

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
        xdmf.exports = [{ id: 1, kind: 'SpeciesExport', speciesId: 1, subdomainId: 1, filename: 'field.vtkhdf', format: 'vtkhdf' }];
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
        spherical1d.exports = [{ id: 1, kind: 'Profile1D', speciesId: 1, filename: 'profile.csv' }];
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

    it('round-trips an optional surface role on region links without changing validation', () => {
        const state = createValidState();
        state.regionLinks = [{ selector: 'front', id: 1, kind: 'surface', role: 'plasma' }];
        const result = validateFestimState(state);
        expect(result.valid).toBe(true);
        expect(result.issues.filter((issue) => issue.category === 'mesh')).toEqual([]);

        const normalized = normalizeProjectFile({ version: FESTIM_STATE_SCHEMA_VERSION, state });
        expect(normalized.project.state.regionLinks).toEqual([{ selector: 'front', id: 1, kind: 'surface', role: 'plasma' }]);

        const withoutRole = createValidState();
        withoutRole.regionLinks = [{ selector: 'front', id: 1, kind: 'surface' }];
        expect(validateFestimState(withoutRole).valid).toBe(true);
        expect(normalizeProjectFile({ version: FESTIM_STATE_SCHEMA_VERSION, state: withoutRole }).project.state.regionLinks).toEqual([
            { selector: 'front', id: 1, kind: 'surface' }
        ]);
    });

    it('preserves and type-checks the optional CAD source hint without probing the filesystem', () => {
        const state = createValidState();
        expect(state.cadSource).toBeUndefined();
        state.cadSource = '/work/component.nuke-cad';
        expect(validateFestimState(state).valid).toBe(true);
        expect(validateFestimState(state).issues.filter((issue) => issue.path === 'cadSource')).toEqual([]);

        const normalized = normalizeProjectFile({ version: FESTIM_STATE_SCHEMA_VERSION, state });
        expect(normalized.project.state.cadSource).toBe('/work/component.nuke-cad');

        const invalid = createValidState();
        (invalid as unknown as Record<string, unknown>).cadSource = 42;
        const issue = validateFestimState(invalid).issues.find((candidate) => candidate.path === 'cadSource');
        expect(issue).toMatchObject({ severity: 'error', category: 'mesh', code: 'invalid-cad-source' });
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

    it('validates static spatial velocity expressions on 2D and 3D meshes', () => {
        const withDimension = (dimension: number) => {
            const state = createValidState();
            state.mesh = [
                {
                    id: 1,
                    kind: 'xdmf',
                    volumeFile: 'volume.xdmf',
                    facetFile: 'facet.xdmf',
                    coordinateSystem: 'cartesian',
                    meshDimension: dimension
                }
            ];
            state.subdomains = [
                { id: 1, kind: 'volume', materialId: 1 },
                { id: 1, kind: 'surface' }
            ];
            state.boundaryConditions.push({ id: 1, kind: 'outflow', surfaceId: 1, speciesId: 1 });
            return state;
        };
        const withVelocity = (state: ReturnType<typeof createValidState>, components: string[]) => {
            state.driftTerms.push({
                id: 1,
                kind: 'advection',
                speciesId: 1,
                subdomainId: 1,
                velocity: { kind: 'expression', args: ['x'], components }
            });
            return state;
        };

        expect(validateFestimState(withVelocity(withDimension(2), ['-4 * 0.001 * x[1] * (x[1] - 1)', '0.0'])).valid).toBe(true);
        expect(validateFestimState(withVelocity(withDimension(3), ['0.0', '-4 * 0.001 * x[2] * (x[2] - 1)', '0.0'])).valid).toBe(true);

        const oneDimensional = withVelocity(createValidState(), ['0.0']);
        expect(validateFestimState(oneDimensional).issues.some((issue) => issue.code === 'unsupported-velocity-dimension')).toBe(true);

        const missingComponents = withDimension(2);
        missingComponents.driftTerms.push({
            id: 1,
            kind: 'advection',
            speciesId: 1,
            subdomainId: 1,
            velocity: { kind: 'expression', args: ['x'] }
        });
        expect(validateFestimState(missingComponents).issues.some((issue) => issue.code === 'invalid-velocity-components')).toBe(true);

        const extraComponents = withVelocity(withDimension(2), ['0.0', '0.0', '0.0']);
        expect(validateFestimState(extraComponents).issues.some((issue) => issue.code === 'invalid-velocity-components')).toBe(true);

        const emptyComponent = withVelocity(withDimension(2), ['0.0', ' ']);
        expect(validateFestimState(emptyComponent).issues.some((issue) => issue.code === 'invalid-velocity-components')).toBe(true);

        const timeDependent = withVelocity(withDimension(2), ['t', '0.0']);
        expect(validateFestimState(timeDependent).issues.some((issue) => issue.code === 'invalid-velocity-expression')).toBe(true);
    });

    it('validates uploaded velocity checkpoints and requires a stored name', () => {
        const checkpointState = (checkpoint: FestimCheckpointImport | undefined) => {
            const state = createValidState();
            state.driftTerms.push({
                id: 1,
                kind: 'advection',
                speciesId: 1,
                subdomainId: 1,
                velocity: {
                    kind: 'fem-function',
                    filename: 'velocity.h5',
                    ...(checkpoint !== undefined ? { checkpoint } : {})
                }
            });
            state.boundaryConditions.push({ id: 1, kind: 'outflow', surfaceId: 1, speciesId: 1 });
            return state;
        };

        const valid = checkpointState({
            filename: 'velocity.h5',
            name: 'parabolic_velocity',
            timestamp: 0,
            backend: 'h5py',
            meshId: 1
        });
        expect(validateFestimState(valid).valid).toBe(true);

        // Legacy filename-only uploads remain valid and default in codegen.
        expect(validateFestimState(checkpointState(undefined)).valid).toBe(true);

        const missingName = checkpointState({ filename: 'velocity.h5', backend: 'h5py' });
        expect(validateFestimState(missingName).issues.some((issue) => issue.code === 'missing-checkpoint-name')).toBe(true);

        const vizFormat = checkpointState({ filename: 'velocity.vtkhdf', name: 'velocity', backend: 'h5py' });
        expect(validateFestimState(vizFormat).issues.some((issue) => issue.code === 'viz-checkpoint-refused')).toBe(true);
    });

    it('validates stress-assisted drift fields and inert warnings', () => {
        const outflow = { id: 2, kind: 'outflow' as const, surfaceId: 1, speciesId: 1 };

        const valid = createValidState();
        valid.driftTerms.push({
            id: 1,
            kind: 'stress',
            speciesId: 1,
            subdomainId: 1,
            partialMolarVolume: 2e-6,
            hydrostaticStress: { kind: 'spatial', expr: '-1e8 * x[0]', args: ['x'] }
        });
        valid.boundaryConditions.push(outflow);
        expect(validateFestimState(valid).valid).toBe(true);

        const missingVolume = createValidState();
        missingVolume.driftTerms.push({
            id: 1,
            kind: 'stress',
            speciesId: 1,
            subdomainId: 1,
            hydrostaticStress: { kind: 'callable', expr: '-1e8 * x[0]', args: ['x'] }
        });
        missingVolume.boundaryConditions.push(outflow);
        expect(validateFestimState(missingVolume).issues.some((issue) => issue.code === 'missing-partial-molar-volume')).toBe(true);

        const missingStress = createValidState();
        missingStress.driftTerms.push({ id: 1, kind: 'stress', speciesId: 1, subdomainId: 1, partialMolarVolume: 2e-6 });
        missingStress.boundaryConditions.push(outflow);
        expect(validateFestimState(missingStress).issues.some((issue) => issue.code === 'missing-hydrostatic-stress')).toBe(true);

        const zeroVolume = createValidState();
        zeroVolume.driftTerms.push({
            id: 1,
            kind: 'stress',
            speciesId: 1,
            subdomainId: 1,
            partialMolarVolume: 0,
            hydrostaticStress: { kind: 'spatial', expr: '-1e8 * x[0]', args: ['x'] }
        });
        zeroVolume.boundaryConditions.push(outflow);
        expect(validateFestimState(zeroVolume).issues.some((issue) => issue.code === 'zero-velocity')).toBe(true);

        const uniformStress = createValidState();
        uniformStress.driftTerms.push({
            id: 1,
            kind: 'stress',
            speciesId: 1,
            subdomainId: 1,
            partialMolarVolume: 2e-6,
            hydrostaticStress: -1e8
        });
        uniformStress.boundaryConditions.push(outflow);
        expect(validateFestimState(uniformStress).issues.some((issue) => issue.code === 'uniform-stress')).toBe(true);

        const timeOnlyStress = createValidState();
        timeOnlyStress.driftTerms.push({
            id: 1,
            kind: 'stress',
            speciesId: 1,
            subdomainId: 1,
            partialMolarVolume: 2e-6,
            hydrostaticStress: { kind: 'tCallable', expr: '-1e8 * t' }
        });
        timeOnlyStress.boundaryConditions.push(outflow);
        expect(validateFestimState(timeOnlyStress).issues.some((issue) => issue.code === 'uniform-stress')).toBe(true);

        const temperatureStress = createValidState();
        temperatureStress.driftTerms.push({
            id: 1,
            kind: 'stress',
            speciesId: 1,
            subdomainId: 1,
            partialMolarVolume: 2e-6,
            hydrostaticStress: { kind: 'callable', expr: '-1e8 + 0.0 * T', args: ['T'] }
        });
        temperatureStress.boundaryConditions.push(outflow);
        expect(validateFestimState(temperatureStress).issues.some((issue) => issue.code === 'uniform-stress')).toBe(false);

        const invalidVolume = createValidState();
        invalidVolume.driftTerms.push({
            id: 1,
            kind: 'stress',
            speciesId: 1,
            subdomainId: 1,
            partialMolarVolume: Number.NaN,
            hydrostaticStress: -1e8
        });
        invalidVolume.boundaryConditions.push(outflow);
        expect(validateFestimState(invalidVolume).issues.some((issue) => issue.code === 'invalid-partial-molar-volume')).toBe(true);

        const spatialTimeOnly = createValidState();
        spatialTimeOnly.driftTerms.push({
            id: 1,
            kind: 'stress',
            speciesId: 1,
            subdomainId: 1,
            partialMolarVolume: { kind: 'tCallable', expr: '2e-6 * x[0]' },
            hydrostaticStress: { kind: 'spatial', expr: '-1e8 * x[0]', args: ['x'] }
        });
        spatialTimeOnly.boundaryConditions.push(outflow);
        expect(validateFestimState(spatialTimeOnly).issues.some((issue) => issue.code === 'invalid-partial-molar-volume')).toBe(true);

        const unknownReferences = createValidState();
        unknownReferences.driftTerms.push({
            id: 1,
            kind: 'stress',
            speciesId: 99,
            subdomainId: 99,
            partialMolarVolume: 2e-6,
            hydrostaticStress: { kind: 'spatial', expr: '-1e8 * x[0]', args: ['x'] }
        });
        unknownReferences.boundaryConditions.push(outflow);
        const referenceIssues = validateFestimState(unknownReferences).issues;
        expect(referenceIssues.some((issue) => issue.code === 'unknown-species')).toBe(true);
        expect(referenceIssues.some((issue) => issue.code === 'unknown-volume')).toBe(true);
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

        const vizSource = createValidState();
        vizSource.temperature = [
            {
                id: 1,
                kind: 'checkpoint',
                file: 'state.bp',
                checkpointSourceFormat: 'vtx'
            }
        ];
        expect(validateFestimState(vizSource).issues.some((issue) => issue.code === 'viz-checkpoint-refused')).toBe(true);

        const backend = createValidState();
        backend.initialConditions.push({ id: 1, kind: 'concentration', checkpoint: { filename: 'state.bp', backend: 'vtx' as 'adios2' } });
        expect(validateFestimState(backend).issues.some((issue) => issue.code === 'invalid-checkpoint-backend')).toBe(true);

        const log = createValidState();
        (log.settings as unknown as Record<string, unknown>).logLevel = 'DEBUG';
        expect(validateFestimState(log).valid).toBe(true);
        (log.settings as unknown as Record<string, unknown>).logLevel = 'VERBOSE';
        expect(validateFestimState(log).issues.some((issue) => issue.code === 'invalid-log-level')).toBe(true);
    });

    it('validates source and initial-condition checkpoint imports', () => {
        const restart = createValidState();
        restart.initialConditions.push({
            id: 1,
            kind: 'concentration',
            volumeId: 1,
            speciesId: 1,
            checkpoint: { filename: 'state.h5', name: 'H', timestamp: 1, backend: 'h5py', family: 'P', order: 1, meshId: 1 }
        });
        restart.sources[0].checkpoint = { filename: 'source.bp', name: 'H', timestamp: 2, backend: 'adios2' };
        const restartResult = validateFestimState(restart);
        expect(restartResult.valid).toBe(true);
        expect(restartResult.issues.some((issue) => issue.code === 'checkpoint-value-conflict')).toBe(true);

        const missingName = createValidState();
        missingName.initialConditions.push({
            id: 1,
            kind: 'concentration',
            volumeId: 1,
            speciesId: 1,
            checkpoint: { filename: 'state.bp' }
        });
        expect(validateFestimState(missingName).issues.some((issue) => issue.code === 'missing-checkpoint-name')).toBe(true);

        const mismatch = createValidState();
        mismatch.sources[0].checkpoint = { filename: 'state.h5', name: 'H', backend: 'adios2' };
        expect(validateFestimState(mismatch).issues.some((issue) => issue.code === 'checkpoint-backend-mismatch')).toBe(true);

        const timestamp = createValidState();
        timestamp.initialConditions.push({
            id: 1,
            kind: 'concentration',
            volumeId: 1,
            speciesId: 1,
            checkpoint: { filename: 'state.bp', name: 'H', timestamp: -1 }
        });
        expect(validateFestimState(timestamp).issues.some((issue) => issue.code === 'invalid-checkpoint-timestamp')).toBe(true);

        const badFile = createValidState();
        badFile.initialConditions.push({
            id: 1,
            kind: 'concentration',
            volumeId: 1,
            speciesId: 1,
            checkpoint: { filename: 'state.txt', name: 'H' }
        });
        expect(validateFestimState(badFile).issues.some((issue) => issue.code === 'invalid-checkpoint-file')).toBe(true);
    });

    it('guards export times and non-Cartesian derived quantities', () => {
        const unsorted = createValidState();
        unsorted.exports = [
            {
                id: 1,
                kind: 'SpeciesExport',
                speciesId: 1,
                subdomainId: 1,
                filename: 'field.vtkhdf',
                format: 'vtkhdf',
                times: [10, 1, 10]
            }
        ];
        expect(validateFestimState(unsorted).issues.some((issue) => issue.code === 'exports.unsorted-times')).toBe(true);

        const invalid = createValidState();
        invalid.exports = [{ id: 1, kind: 'SpeciesExport', speciesId: 1, filename: 'field.vtkhdf', format: 'vtkhdf', times: [0, -1] }];
        expect(validateFestimState(invalid).issues.some((issue) => issue.code === 'exports.invalid-times')).toBe(true);

        const near = createValidState();
        near.exports = [
            {
                id: 1,
                kind: 'SpeciesExport',
                speciesId: 1,
                filename: 'field.vtkhdf',
                format: 'vtkhdf',
                times: [1, 1.000001]
            }
        ];
        expect(validateFestimState(near).issues.some((issue) => issue.code === 'exports.near-duplicate-times')).toBe(true);

        const cylindrical = createValidState();
        cylindrical.mesh[0].coordinateSystem = 'cylindrical';
        expect(validateFestimState(cylindrical).issues.some((issue) => issue.code === 'exports.non-cartesian-derived')).toBe(true);

        const cylindricalFlux = createValidState();
        cylindricalFlux.mesh[0].coordinateSystem = 'cylindrical';
        cylindricalFlux.exports = [{ id: 1, kind: 'SurfaceFlux', speciesId: 1, surfaceId: 1, filename: 'flux.csv' }];
        expect(validateFestimState(cylindricalFlux).issues.some((issue) => issue.code === 'exports.non-cartesian-derived')).toBe(false);

        const mixedDomain = createValidDiscontinuousState();
        mixedDomain.exports = [
            {
                id: 1,
                kind: 'CustomFieldExport',
                expression: 'x[0]',
                filename: 'custom.vtkhdf',
                format: 'vtkhdf',
                subdomainId: 1,
                times: [1, 2]
            }
        ];
        const mixedIssues = validateFestimState(mixedDomain).issues;
        expect(mixedIssues.some((issue) => issue.code === 'exports.mixed-domain-times')).toBe(true);
        expect(mixedIssues.some((issue) => issue.code === 'exports.mixed-domain-time-expression')).toBe(false);

        const timeDependent = createValidDiscontinuousState();
        timeDependent.exports = [
            {
                id: 1,
                kind: 'CustomFieldExport',
                expression: 't * x[0]',
                filename: 'custom.vtkhdf',
                format: 'vtkhdf',
                subdomainId: 1
            }
        ];
        expect(validateFestimState(timeDependent).issues.some((issue) => issue.code === 'exports.mixed-domain-time-expression')).toBe(true);
    });

    it('validates enclosures with a discontinuous problem and gas species', () => {
        const state = createValidDiscontinuousState();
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

        const badVolume = createValidDiscontinuousState();
        badVolume.gasSpecies = [{ id: 1, name: 'H2' }];
        badVolume.enclosures = [{ id: 1, volume: 0, speciesIds: [1], temperature: 500, openings: [{ kind: 'pump', pumpingSpeed: 1e-4 }] }];
        expect(validateFestimState(badVolume).issues.some((issue) => issue.code === 'invalid-enclosure-volume')).toBe(true);

        const noSpecies = createValidDiscontinuousState();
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
        expect(validateFestimState(continuous).issues.some((issue) => issue.code === 'enclosures.requires-discontinuous')).toBe(true);

        const probe = createValidDiscontinuousState();
        probe.runtimeCapabilities = { hasRealFunctionSpace: false };
        probe.gasSpecies = [{ id: 1, name: 'H2' }];
        probe.enclosures = [{ id: 1, volume: 1e-3, speciesIds: [1], temperature: 500, openings: [{ kind: 'pump', pumpingSpeed: 1e-4 }] }];
        expect(validateFestimState(probe).issues.some((issue) => issue.code === 'dolfinx-enclosure-unsupported')).toBe(true);
    });

    it('checks enclosure contact surfaces and area measurability', () => {
        const state = createValidDiscontinuousState();
        state.settings.transient = true;
        state.gasSpecies = [{ id: 1, name: 'H2' }];
        state.enclosures = [
            { id: 1, volume: 1e-3, speciesIds: [1], temperature: 500, surfaceIds: [99], openings: [{ kind: 'pump', pumpingSpeed: 1e-4 }] }
        ];
        expect(validateFestimState(state).issues.some((issue) => issue.code === 'unknown-contact-surface')).toBe(true);

        const listForm = createValidDiscontinuousState();
        listForm.settings.transient = true;
        listForm.gasSpecies = [{ id: 1, name: 'H2' }];
        listForm.enclosures = [
            { id: 1, volume: 1e-3, speciesIds: [1], temperature: 500, surfaceIds: [1], openings: [{ kind: 'pump', pumpingSpeed: 1e-4 }] }
        ];
        expect(validateFestimState(listForm).issues.some((issue) => issue.code === 'missing-surface-areas')).toBe(true);

        const dictForm = createValidDiscontinuousState();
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
        const loneFlow = createValidDiscontinuousState();
        loneFlow.settings.transient = false;
        loneFlow.gasSpecies = [{ id: 1, name: 'H2' }];
        loneFlow.enclosures = [
            { id: 1, volume: 1e-3, speciesIds: [1], temperature: 500, openings: [{ kind: 'prescribed-flow-rate', flowRate: 1e18 }] }
        ];
        expect(validateFestimState(loneFlow).issues.some((issue) => issue.code === 'undetermined-pressure')).toBe(true);

        const pumpDetermined = createValidDiscontinuousState();
        pumpDetermined.settings.transient = false;
        pumpDetermined.gasSpecies = [{ id: 1, name: 'H2' }];
        pumpDetermined.enclosures = [
            { id: 1, volume: 1e-3, speciesIds: [1], temperature: 500, openings: [{ kind: 'pump', pumpingSpeed: 1e-4 }] }
        ];
        expect(validateFestimState(pumpDetermined).valid).toBe(true);

        const badConnection = createValidDiscontinuousState();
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
        const coupled = createValidDiscontinuousState();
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

        const strong = createValidDiscontinuousState();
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

        const surface = createValidDiscontinuousState();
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
        const spatial = createValidDiscontinuousState();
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

        const repeated = createValidDiscontinuousState();
        repeated.settings.transient = true;
        repeated.gasSpecies = [{ id: 1, name: 'H2' }];
        repeated.enclosures = [
            { id: 1, volume: 1e-3, speciesIds: [1], temperature: 500, openings: [{ kind: 'pump', pumpingSpeed: 1e-4 }] },
            { id: 2, volume: 1e-3, speciesIds: [1], temperature: 500, openings: [{ kind: 'pump', pumpingSpeed: 1e-4 }] }
        ];
        expect(validateFestimState(repeated).issues.some((issue) => issue.code === 'gas-species-shared')).toBe(true);
    });
});

/** A valid discontinuous fixture with an interface, a point manifold, and an enclosure. */
function createDiscontinuousFixture() {
    const state = createDefaultFestimState();
    state.mesh.push({ id: 1, kind: 'mesh1d', coordinateSystem: 'cartesian', vertices: [0, 0.5, 1] });
    state.materials.push({ id: 1, name: 'W', d0: 1e-10, eD: 0.5, solubilityLaw: 'sievert', kS0: 1e20, eKS: 0.3 });
    state.subdomains.push(
        { id: 1, kind: 'volume', borders: [0, 0.5], materialId: 1 },
        { id: 2, kind: 'volume', borders: [0.5, 1], materialId: 1 },
        { id: 3, kind: 'volume', dim: 0, x: 0.75, materialId: 1 },
        { id: 1, kind: 'surface', x: 0 },
        { id: 2, kind: 'surface', x: 1 }
    );
    state.species.push({ id: 1, name: 'H', mobile: true, subdomains: [1, 2] });
    state.sources.push({ id: 1, kind: 'particle', volumeId: 1, speciesId: 1, value: 0 });
    state.temperature.push({ id: 1, kind: 'constant', value: 500 });
    state.settings.transient = true;
    state.settings.finalTime = 10;
    state.settings.stepsize = { initialValue: 0.5 };
    state.interfaces.push({ id: 4, subdomains: [1, 2], method: 'penalty', penaltyTerm: 10, mode: 'lte' });
    state.gasSpecies = [{ id: 1, name: 'H2', initialPressure: 1e5 }];
    state.enclosures.push({
        id: 1,
        volume: 1e-3,
        speciesIds: [1],
        temperature: 500,
        surfaces: [{ surfaceId: 1, area: 1e-4 }],
        openings: [{ kind: 'pump', pumpingSpeed: 1e-4 }]
    });
    state.problemKind = 'discontinuous';
    return state;
}

describe('FESTIM problem-family validation', () => {
    it.each([
        {
            label: 'continuous with an enclosure',
            build: () => {
                const state = createValidState();
                state.enclosures.push({ id: 1, volumeId: 1 });
                return state;
            },
            code: 'enclosures.requires-discontinuous'
        },
        {
            label: 'continuous with an interface',
            build: () => {
                const state = createValidState();
                state.interfaces.push({ id: 1, subdomains: [1, 1] });
                return state;
            },
            code: 'interfaces.requires-discontinuous'
        },
        {
            label: 'continuous with a manifold dim',
            build: () => {
                const state = createValidState();
                state.subdomains[0].dim = 1;
                return state;
            },
            code: 'subdomains.manifold-requires-discontinuous'
        },
        {
            label: 'continuous with a species restriction',
            build: () => {
                const state = createValidState();
                state.species[0].subdomains = [1];
                return state;
            },
            code: 'species.subdomains-require-discontinuous'
        },
        {
            label: 'continuous with an implicit-species restriction',
            build: () => {
                const state = createValidState();
                state.implicitSpecies = [{ id: 1, n: 1e23, subdomains: [1] }];
                return state;
            },
            code: 'implicitSpecies.subdomains-require-discontinuous'
        },
        {
            label: 'change of variable',
            build: () => {
                const state = createValidState();
                (state as unknown as Record<string, unknown>).problemKind = 'changevar';
                return state;
            },
            code: 'problem.changevar-refused'
        },
        {
            label: 'discontinuous without species subdomains',
            build: () => {
                const state = createValidState();
                state.problemKind = 'discontinuous';
                return state;
            },
            code: 'species.subdomains-required'
        },
        {
            label: 'discontinuous with empty species subdomains',
            build: () => {
                const state = createValidDiscontinuousState();
                state.species[0].subdomains = [];
                return state;
            },
            code: 'species.subdomains-required'
        },
        {
            label: 'discontinuous with duplicate species subdomains',
            build: () => {
                const state = createValidDiscontinuousState();
                state.species[0].subdomains = [1, 1];
                return state;
            },
            code: 'species.subdomains-duplicate'
        },
        {
            label: 'discontinuous with unknown species subdomains',
            build: () => {
                const state = createValidDiscontinuousState();
                state.species[0].subdomains = [99];
                return state;
            },
            code: 'species.subdomains-unknown'
        },
        {
            label: 'discontinuous without implicit-species subdomains',
            build: () => {
                const state = createValidDiscontinuousState();
                state.implicitSpecies = [{ id: 1, n: 1e23 }];
                return state;
            },
            code: 'implicitSpecies.subdomains-required'
        },
        {
            label: 'drift on a point manifold',
            build: () => {
                const state = createDiscontinuousFixture();
                state.driftTerms.push({ id: 1, kind: 'soret', speciesId: 1, qStar: 0.2, subdomainId: 3 });
                return state;
            },
            code: 'drift.terms.point-manifold'
        },
        {
            label: 'manifold id sharing the facet namespace',
            build: () => {
                const state = createDiscontinuousFixture();
                state.subdomains.push({ id: 2, kind: 'volume', dim: 0, x: 0.25 });
                return state;
            },
            code: 'subdomains.facet-duplicate'
        },
        {
            label: 'interface id sharing the facet namespace',
            build: () => {
                const state = createDiscontinuousFixture();
                state.interfaces = [{ id: 1, subdomains: [1, 2], method: 'penalty', penaltyTerm: 10, mode: 'lte' }];
                return state;
            },
            code: 'subdomains.facet-duplicate'
        }
    ])('$label', ({ build, code }) => {
        expect(validateFestimState(build()).issues.some((issue) => issue.code === code)).toBe(true);
    });

    it('accepts a valid discontinuous fixture with an interface, a point manifold, and an enclosure', () => {
        const result = validateFestimState(createDiscontinuousFixture());
        expect(result.issues.filter((issue) => issue.severity === 'error')).toEqual([]);
        expect(result.valid).toBe(true);
    });

    it('accepts a restricted species whose volumes exist', () => {
        const state = createDiscontinuousFixture();
        state.species[0].subdomains = [1];
        expect(validateFestimState(state).valid).toBe(true);
    });

    it('applies codimension rules for 1D, 2D, and 3D meshes', () => {
        const volumeAllowed: Record<number, number[]> = { 1: [1, 0], 2: [2, 1], 3: [3, 2] };
        const surfaceAllowed: Record<number, number[]> = { 1: [0], 2: [1, 0], 3: [2, 1] };
        const buildState = (meshDim: number, kind: 'volume' | 'surface', dim: number) => {
            const state = createDefaultFestimState();
            state.mesh = [{ id: 1, kind: 'dolfinx', dolfinxMesh: 'mesh', coordinateSystem: 'cartesian', meshDimension: meshDim }];
            state.subdomains =
                kind === 'volume'
                    ? [{ id: 1, kind: 'volume', dim }]
                    : [
                          { id: 1, kind: 'volume' },
                          { id: 2, kind: 'surface', dim }
                      ];
            return state;
        };
        for (const meshDim of [1, 2, 3]) {
            for (const dim of [0, 1, 2, 3]) {
                const volumeHasCodimError = validateFestimState(buildState(meshDim, 'volume', dim)).issues.some(
                    (issue) => issue.code === 'subdomains.codim' || issue.code === 'subdomains.dim-negative'
                );
                expect(volumeHasCodimError, `volume dim=${dim} on ${meshDim}D`).toBe(!volumeAllowed[meshDim].includes(dim));
                const surfaceHasCodimError = validateFestimState(buildState(meshDim, 'surface', dim)).issues.some(
                    (issue) => issue.code === 'subdomains.codim' || issue.code === 'subdomains.dim-negative'
                );
                expect(surfaceHasCodimError, `surface dim=${dim} on ${meshDim}D`).toBe(!surfaceAllowed[meshDim].includes(dim));
            }
        }
    });

    it('rejects a point manifold once the mesh dimension exceeds one', () => {
        const state = createDiscontinuousFixture();
        state.mesh = [{ id: 1, kind: 'dolfinx', dolfinxMesh: 'mesh', coordinateSystem: 'cartesian', meshDimension: 3 }];
        state.subdomains = state.subdomains.filter((entry) => entry.id !== 3 || entry.kind === 'surface');
        state.subdomains.push({ id: 3, kind: 'volume', dim: 0 });
        const result = validateFestimState(state);
        expect(result.issues.some((issue) => issue.code === 'subdomains.codim')).toBe(true);
    });

    it('counts a manifold surface once in the facet namespace', () => {
        const unique = createDiscontinuousFixture();
        unique.subdomains.push({ id: 5, kind: 'surface', dim: 0, x: 0.25 });
        expect(validateFestimState(unique).issues.some((issue) => issue.code === 'subdomains.facet-duplicate')).toBe(false);

        const collision = createDiscontinuousFixture();
        collision.subdomains.push({ id: 4, kind: 'surface', dim: 0, x: 0.25 });
        expect(validateFestimState(collision).issues.some((issue) => issue.code === 'subdomains.facet-duplicate')).toBe(true);
    });

    it('keeps run history out of the default state and validates recorded runs', () => {
        expect(createDefaultFestimState().runHistory).toBeUndefined();

        const state = createValidState();
        state.runHistory = [createRunHistoryEntry(1), createRunHistoryEntry(2)];
        expect(validateFestimState(state).valid).toBe(true);
    });

    it('reports duplicate, zero, and non-finite run history values', () => {
        const duplicate = createValidState();
        duplicate.runHistory = [createRunHistoryEntry(1), createRunHistoryEntry(1)];
        expect(validateFestimState(duplicate).issues.some((issue) => issue.code === 'duplicate-id')).toBe(true);

        const zero = createValidState();
        zero.runHistory = [createRunHistoryEntry(0)];
        expect(validateFestimState(zero).issues.some((issue) => issue.code === 'zero-id')).toBe(true);

        const negative = createValidState();
        negative.runHistory = [createRunHistoryEntry(-1)];
        expect(validateFestimState(negative).issues.some((issue) => issue.code === 'invalid-run-history-id')).toBe(true);

        const nonFinite = createValidState();
        const entry = createRunHistoryEntry(1);
        entry.rows[0].latest = Number.NaN;
        nonFinite.runHistory = [entry];
        expect(validateFestimState(nonFinite).issues.some((issue) => issue.code === 'invalid-run-history-value')).toBe(true);

        const badSampleCount = createValidState();
        const badRows = createRunHistoryEntry(1);
        badRows.rows[0].rows = -1;
        badSampleCount.runHistory = [badRows];
        expect(validateFestimState(badSampleCount).issues.some((issue) => issue.code === 'invalid-run-history-rows')).toBe(true);

        const badProcesses = createValidState();
        badProcesses.runHistory = [{ ...createRunHistoryEntry(1), processes: FESTIM_MAX_MPI_PROCESSES + 1 }];
        expect(validateFestimState(badProcesses).issues.some((issue) => issue.code === 'invalid-run-history-processes')).toBe(true);
    });

    it('caps run history at the documented maximum', () => {
        const state = createValidState();
        state.runHistory = Array.from({ length: FESTIM_MAX_RUN_HISTORY + 1 }, (_, index) => createRunHistoryEntry(index + 1));
        const result = validateFestimState(state);
        expect(result.valid).toBe(false);
        expect(result.issues.some((issue) => issue.code === 'run-history-too-long')).toBe(true);
    });

    it('refuses artifact paths and malformed timestamps in run history', () => {
        const pathState = createValidState();
        const pathEntry = createRunHistoryEntry(1);
        pathEntry.rows[0].filename = '/tmp/run/inventory.csv';
        pathState.runHistory = [pathEntry];
        expect(validateFestimState(pathState).issues.some((issue) => issue.code === 'run-history-path-not-allowed')).toBe(true);

        const timestampState = createValidState();
        timestampState.runHistory = [{ ...createRunHistoryEntry(1), recordedAt: 'not-a-date' }];
        expect(validateFestimState(timestampState).issues.some((issue) => issue.code === 'invalid-run-history-timestamp')).toBe(true);
    });

    it('accepts bounded run-level derived series and validates their sources', () => {
        const state = createValidState();
        const entry = createRunHistoryEntry(1);
        entry.derivedSeries = [createDerivedSeries(1)];
        state.runHistory = [entry];
        expect(validateFestimState(state).valid).toBe(true);

        const badPath = createValidState();
        const pathSeries = createDerivedSeries(1);
        pathSeries.sources[0].filename = '/tmp/run/left.csv';
        badPath.runHistory = [{ ...createRunHistoryEntry(1), derivedSeries: [pathSeries] }];
        expect(validateFestimState(badPath).issues.some((issue) => issue.code === 'run-history-path-not-allowed')).toBe(true);

        const badExpression = createValidState();
        const expressionSeries = createDerivedSeries(1);
        expressionSeries.expression = ' '.repeat(3);
        badExpression.runHistory = [{ ...createRunHistoryEntry(1), derivedSeries: [expressionSeries] }];
        expect(validateFestimState(badExpression).issues.some((issue) => issue.code === 'invalid-run-derived-series-expression')).toBe(
            true
        );

        const badSourceName = createValidState();
        const sourceSeries = createDerivedSeries(1);
        sourceSeries.sources[0].name = 'left flux';
        badSourceName.runHistory = [{ ...createRunHistoryEntry(1), derivedSeries: [sourceSeries] }];
        expect(validateFestimState(badSourceName).issues.some((issue) => issue.code === 'invalid-run-derived-series-source')).toBe(true);

        const badValue = createValidState();
        const valueSeries = createDerivedSeries(1);
        valueSeries.latest = Number.NaN;
        badValue.runHistory = [{ ...createRunHistoryEntry(1), derivedSeries: [valueSeries] }];
        expect(validateFestimState(badValue).issues.some((issue) => issue.code === 'invalid-run-derived-series-value')).toBe(true);

        const badSamples = createValidState();
        const sampleSeries = createDerivedSeries(1);
        sampleSeries.samples = -1;
        badSamples.runHistory = [{ ...createRunHistoryEntry(1), derivedSeries: [sampleSeries] }];
        expect(validateFestimState(badSamples).issues.some((issue) => issue.code === 'invalid-run-derived-series-samples')).toBe(true);

        const badAlignment = createValidState();
        const alignmentSeries = createDerivedSeries(1);
        (alignmentSeries as { alignment?: string }).alignment = 'nearest';
        badAlignment.runHistory = [{ ...createRunHistoryEntry(1), derivedSeries: [alignmentSeries] }];
        expect(validateFestimState(badAlignment).issues.some((issue) => issue.code === 'invalid-run-derived-series-alignment')).toBe(true);
    });

    it('caps and de-duplicates run-level derived series', () => {
        const tooMany = createValidState();
        tooMany.runHistory = [
            {
                ...createRunHistoryEntry(1),
                derivedSeries: Array.from({ length: FESTIM_MAX_RUN_DERIVED_SERIES + 1 }, (_, index) => createDerivedSeries(index + 1))
            }
        ];
        expect(validateFestimState(tooMany).issues.some((issue) => issue.code === 'run-derived-series-too-many')).toBe(true);

        const duplicate = createValidState();
        duplicate.runHistory = [{ ...createRunHistoryEntry(1), derivedSeries: [createDerivedSeries(1), createDerivedSeries(1)] }];
        expect(validateFestimState(duplicate).issues.some((issue) => issue.code === 'duplicate-id')).toBe(true);
    });
});

function createRunHistoryEntry(id: number): FestimRunHistoryEntry {
    return {
        id,
        recordedAt: `2026-01-${String(Math.min(id, 28)).padStart(2, '0')}T00:00:00.000Z`,
        label: `Run ${id}`,
        finalTime: 100,
        processes: 1,
        rows: [
            {
                exportId: 1,
                kind: 'TotalVolume',
                label: 'Hydrogen inventory',
                unit: 'atoms',
                filename: 'inventory.csv',
                latest: 10,
                min: 0,
                max: 10,
                rows: 3,
                target: 'bulk'
            }
        ]
    };
}

function createDerivedSeries(id: number) {
    return {
        id,
        name: `Total flux ${id}`,
        unit: 'particles/m²/s',
        expression: 'left_flux + right_flux',
        sources: [
            { exportId: 1, name: 'left_flux', label: 'left flux', column: 'left', filename: 'left.csv' },
            { exportId: 2, name: 'right_flux', label: 'right flux', column: 'right', filename: 'right.csv' }
        ],
        latest: 42,
        min: 11,
        max: 42,
        samples: 4,
        alignment: 'exact' as const
    };
}
