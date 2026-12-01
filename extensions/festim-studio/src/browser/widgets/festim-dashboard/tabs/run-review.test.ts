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
import { buildFestimProjectTemplate } from '../../../../common/project-templates';
import { computeSetupChecklist } from '../../../../common/run-readiness';
import type { FestimEnvironmentStatus } from '../../../festim-environment-service';
import { checkParallelGuards, type FestimParallelGuards } from '../../../../common/festim-run-command';
import {
    createDefaultFestimState,
    validateFestimState,
    type FestimState,
    type FestimValidationIssue
} from '../../../../common/festim-state-schema';
import {
    buildRunReview,
    reviewFindings,
    type FestimRunReview,
    type FestimRunReviewSection,
    type FestimRunReviewSectionId
} from './run-review';

/** Ready environment snapshot used by most cases. */
function readyEnvironment(): FestimEnvironmentStatus {
    return {
        ready: true,
        environment: {
            name: 'festim-test',
            pythonPath: '/opt/conda/envs/festim-test/bin/python',
            type: 'conda',
            version: '3.13.5'
        },
        pythonCommand: '/opt/conda/envs/festim-test/bin/python',
        missingPackages: [],
        versions: { festim: '2.2.0', dolfinx: '0.9.0' }
    };
}

/** Project a TDS template through the review model. */
function reviewFor(
    state: FestimState,
    environment: FestimEnvironmentStatus = readyEnvironment(),
    issues: FestimValidationIssue[] = validateFestimState(state).issues,
    processes = 1,
    parallelGuard?: FestimParallelGuards
): FestimRunReview {
    return buildRunReview({
        state,
        environment,
        issues,
        checklist: computeSetupChecklist(state),
        processes,
        parallelGuard
    });
}

/** Resolve a section, failing loudly when the model drops it. */
function section(review: FestimRunReview, id: FestimRunReviewSectionId): FestimRunReviewSection {
    const found = review.sections.find((entry) => entry.id === id);
    if (found === undefined) {
        throw new Error(`Missing review section ${id}`);
    }
    return found;
}

/** Create a finding with the required category/severity/message fields. */
function finding(
    severity: FestimValidationIssue['severity'],
    category: FestimValidationIssue['category'],
    message: string,
    overrides: Partial<FestimValidationIssue> = {}
): FestimValidationIssue {
    return { severity, category, message, ...overrides };
}

describe('buildRunReview', () => {
    it('reports a ready TDS case with all sections and environment details', () => {
        const state = buildFestimProjectTemplate('tds-1d');
        const review = reviewFor(state);

        expect(review.sections).toHaveLength(11);
        expect(review.errors).toBe(0);
        expect(review.ready).toBe(true);
        expect(review.sections.map((entry) => entry.id)).toEqual([
            'environment',
            'mesh',
            'materials',
            'species',
            'boundary-conditions',
            'sources-ics',
            'temperature',
            'settings',
            'parallel',
            'exports',
            'validation'
        ]);

        const environment = section(review, 'environment');
        expect(environment.status).toBe('ready');
        expect(environment.summary).toContain('festim-test');
        expect(environment.summary).toContain('FESTIM 2.2.0');
        expect(environment.details.join('\n')).toContain('DOLFINx 0.9.0');

        expect(section(review, 'mesh').summary).toContain('Mesh1D');
        expect(section(review, 'materials').summary).toContain('1 material');
        expect(section(review, 'species').summary).toContain('3 species');
        expect(section(review, 'species').summary).toContain('2 immobile');
        expect(section(review, 'settings').summary).toContain('Transient');
        expect(section(review, 'settings').summary).toContain('PETSc Default (direct LU)');
        expect(section(review, 'parallel').summary).toBe('Serial (1 MPI process)');
        expect(section(review, 'validation').summary).toBe('No validation findings');
    });

    it('keeps warnings advisory and never blocks a warnings-only case', () => {
        const state = buildFestimProjectTemplate('tds-1d');
        const review = reviewFor(state, readyEnvironment(), [
            finding('warning', 'exports', 'Profile1D is truncated per rank under MPI.', { code: 'profile-parallel', path: 'exports.1' })
        ]);

        expect(review.ready).toBe(true);
        expect(review.errors).toBe(0);
        expect(review.warnings).toBeGreaterThan(0);
        expect(section(review, 'exports').status).toBe('warning');
        expect(section(review, 'exports').fix?.tabId).toBe('exports');
        expect(section(review, 'validation').status).toBe('warning');
    });

    it('turns a checklist-backed schema error into an error section with the card fix', () => {
        const state = buildFestimProjectTemplate('tds-1d');
        state.materials[0].d0 = 0;
        const review = reviewFor(state);

        expect(review.ready).toBe(false);
        expect(review.errors).toBeGreaterThan(0);
        const materials = section(review, 'materials');
        expect(materials.status).toBe('error');
        expect(materials.fix?.tabId).toBe('materials');
        expect(materials.fix?.focusPath).toBe('materials.1');
        expect(section(review, 'validation').status).toBe('error');
    });

    it('computes the checklist and local findings when the caller passes neither', () => {
        const state = buildFestimProjectTemplate('tds-1d');
        state.materials[0].d0 = 0;
        const review = buildRunReview({
            state,
            environment: readyEnvironment(),
            issues: [],
            checklist: [],
            processes: 1
        });

        expect(review.ready).toBe(false);
        expect(section(review, 'materials').status).toBe('error');
        expect(section(review, 'validation').details.length).toBeGreaterThan(0);
    });

    it('shows environment checking as a warning and a missing package set as an error', () => {
        const state = buildFestimProjectTemplate('tds-1d');
        const checking = reviewFor(state, { ready: false, checking: true, missingPackages: [] });
        expect(section(checking, 'environment').status).toBe('warning');
        expect(section(checking, 'environment').summary).toContain('Checking');
        expect(checking.ready).toBe(true);

        const missing = reviewFor(state, {
            ready: false,
            environment: {
                name: 'festim-test',
                pythonPath: '/opt/conda/envs/festim-test/bin/python',
                type: 'conda',
                version: '3.13.5'
            },
            pythonCommand: '/opt/conda/envs/festim-test/bin/python',
            missingPackages: ['festim', 'dolfinx'],
            error: 'Missing required packages in festim-test.'
        });
        const environment = section(missing, 'environment');
        expect(environment.status).toBe('error');
        expect(environment.summary).toContain('missing 2 packages');
        expect(environment.details.join('\n')).toContain('Missing packages: festim, dolfinx');
        expect(environment.details.join('\n')).toContain('Missing required packages in festim-test.');
        expect(missing.ready).toBe(false);
    });

    it('reports mesh, material, and boundary-condition counts', () => {
        const state = buildFestimProjectTemplate('tds-1d');
        const review = reviewFor(state);

        const mesh = section(review, 'mesh');
        expect(mesh.details.join('\n')).toContain('1 volume');
        expect(mesh.details.join('\n')).toContain('2 surfaces');
        expect(mesh.details.join('\n')).toContain('cartesian');

        const materials = section(review, 'materials');
        expect(materials.summary).toContain('1 material');
        expect(materials.summary).toContain('1/1 volumes bound');
        expect(materials.details.join('\n')).toContain('1 of 1 volume subdomain bound to a material');

        const boundary = section(review, 'boundary-conditions');
        expect(boundary.summary).toContain('2 boundary conditions');
        expect(boundary.summary).toContain('2/2 surfaces covered');
        expect(boundary.details.join('\n')).toContain('fixed-concentration (2)');
    });

    it('warns when a surface subdomain has no boundary condition without blocking the run', () => {
        const state = buildFestimProjectTemplate('tds-1d');
        state.boundaryConditions = state.boundaryConditions.filter((condition) => condition.id !== 2);
        const review = reviewFor(state);
        const boundary = section(review, 'boundary-conditions');

        expect(boundary.status).toBe('warning');
        expect(boundary.summary).toContain('1/2 surfaces covered');
        expect(boundary.details.join('\n')).toContain('No boundary condition: surface 2');
        expect(boundary.fix?.tabId).toBe('boundary-conditions');
        expect(review.ready).toBe(true);
    });

    it('reports a parallel guard refusal and the serial fallback', () => {
        const state = buildFestimProjectTemplate('tds-1d');
        state.subdomains.push({ id: 9, kind: 'volume', dim: 0 });
        const guard = checkParallelGuards(state, { processes: 4 });
        expect(guard.refused).toBeDefined();

        const review = reviewFor(state, readyEnvironment(), validateFestimState(state).issues, 4, guard);
        const parallel = section(review, 'parallel');
        expect(parallel.status).toBe('error');
        expect(parallel.summary).toBe('4 MPI processes');
        expect(parallel.details.join('\n')).toContain('Blocked:');
        expect(parallel.details.join('\n')).toContain('Serial fallback');
        expect(review.ready).toBe(false);
    });

    it('recomputes the parallel guards when Results does not pass them', () => {
        const state = buildFestimProjectTemplate('tds-1d');
        state.subdomains.push({ id: 9, kind: 'volume', dim: 0 });
        const review = reviewFor(state, readyEnvironment(), validateFestimState(state).issues, 4);
        const parallel = section(review, 'parallel');
        expect(parallel.status).toBe('error');
        expect(parallel.details.join('\n')).toContain('Interior manifolds cannot be used in parallel');
    });

    it('summarizes export kinds and field formats, including checkpoint notes', () => {
        const state = buildFestimProjectTemplate('tds-1d');
        state.exports.push({
            id: 9,
            kind: 'SpeciesExport',
            filename: 'H.bp',
            speciesId: 1,
            format: 'checkpoint'
        });
        const review = reviewFor(state);
        const exports = section(review, 'exports');

        expect(exports.summary).toContain('9 exports');
        expect(exports.summary).toContain('SpeciesExport');
        expect(exports.details.join('\n')).toContain('Field formats:');
        expect(exports.details.join('\n')).toContain('checkpoint (1)');
        expect(exports.details.join('\n')).toContain('restart inputs, not visualisation files');
        expect(exports.status).toBe('ready');
    });

    it('lists only the first three findings and keeps their fix targets', () => {
        const state = buildFestimProjectTemplate('tds-1d');
        const issues = [
            finding('warning', 'exports', 'warning one'),
            finding('error', 'settings', 'error for settings', { path: 'settings.atol' }),
            finding('error', 'materials', 'error for material', { path: 'materials.1.d0' }),
            finding('error', 'mesh', 'error for mesh', { path: 'mesh.1' }),
            finding('info', 'general', 'info only')
        ];
        const review = reviewFor(state, readyEnvironment(), issues);
        const validation = section(review, 'validation');

        expect(validation.details.slice(0, 3)).toEqual(['error: error for material', 'error: error for mesh', 'error: error for settings']);
        expect(validation.details[3]).toContain('2 more findings');
        expect(validation.summary).toBe('3 errors · 1 warning · 1 info');
        expect(validation.fix).toEqual({ tabId: 'materials', focusPath: 'materials.1' });

        const rows = reviewFindings(issues);
        expect(rows).toHaveLength(3);
        expect(rows.map((row) => row.target.tabId)).toEqual(['materials', 'mesh', 'settings']);
    });

    it('reports a steady heat-only case ready without a species', () => {
        const state: FestimState = createDefaultFestimState();
        state.mesh.push({ id: 1, kind: 'mesh1d', vertices: [0, 0.5, 1] });
        state.materials.push({ id: 1, name: 'W', thermalConductivity: 100 });
        state.subdomains.push({ id: 1, kind: 'volume', borders: [0, 1], materialId: 1 });
        state.subdomains.push({ id: 2, kind: 'surface', x: 0 });
        state.sources = [{ id: 1, kind: 'heat', volumeId: 1, value: 1e6 }];
        state.boundaryConditions = [{ id: 1, kind: 'fixed-temperature', surfaceId: 2, value: 500 }];
        state.heatProblem.push({ id: 1, settings: { ...state.settings, atol: 1e-8 } });
        state.exports = [{ id: 1, kind: 'TemperatureExport', filename: 'temperature.vtkhdf', format: 'vtkhdf' }];

        const review = reviewFor(state);
        const species = section(review, 'species');
        expect(species.status).toBe('ready');
        expect(species.summary).toBe('Heat-only · no species');
        expect(species.details.join('\n')).toContain('no hydrogen species');

        const materials = section(review, 'materials');
        expect(materials.details.join('\n')).not.toContain('missing D₀ / E_D');

        expect(section(review, 'settings').summary).toContain('Steady');
        expect(section(review, 'exports').summary).toContain('TemperatureExport');
        expect(review.ready).toBe(true);
    });

    it('never reports ready while any section carries an error', () => {
        const state = buildFestimProjectTemplate('tds-1d');
        const review = reviewFor(state, readyEnvironment(), [finding('error', 'general', 'case-wide error')]);
        expect(section(review, 'validation').status).toBe('error');
        expect(review.ready).toBe(false);
    });
});
