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
import type { OpenFOAMCaseState } from './openfoam-state-schema';
import { createDefaultOpenFOAMState, OPENFOAM_STATE_SCHEMA_VERSION, validateOpenFOAMState } from './openfoam-state-schema';
import type { OpenFOAMCustomState } from './openfoam-custom-state';
import { customProjectFindings, newCustomCase } from './openfoam-custom-state';

function codes(state: OpenFOAMCaseState): string[] {
    return validateOpenFOAMState(state).map((finding) => finding.code);
}

function clone<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
}

describe('createDefaultOpenFOAMState', () => {
    it('returns the guided one-group slab with tutorial cross sections', () => {
        const state = createDefaultOpenFOAMState();
        expect(state.templateId).toBe('slab-1d-1g');
        expect(state.solver).toBe('GeN-Foam');
        expect(state.mesh.length).toBe(1.5);
        expect(state.mesh.cells).toBe(150);
        expect(state.mesh.crossSection).toEqual([0.1, 0.1]);
        const zone = state.nuclearData.zones[0];
        expect(zone.name).toBe('zone0');
        expect(zone.fuelFraction).toBe(0.4);
        expect(zone.removalXS).toEqual([5.0082]);
        expect(zone.nuFissionXS).toEqual([5.5675]);
        expect(zone.diffusionCoefficient).toEqual([0.1275]);
        expect(zone.inverseVelocity).toEqual([7.1e-8]);
        expect(zone.decayConstant).toHaveLength(6);
        expect(zone.delayedFraction).toHaveLength(6);
        expect(state.run.endTime).toBe(1);
        expect(state.run.deltaT).toBe(1e-9);
        expect(state.run.writeControl).toBe('adjustableRunTime');
        expect(state.run.adjustTimeStep).toBe(true);
        expect(state.boundaryConditions.map((boundary) => boundary.patch)).toEqual(['walls', 'top', 'bottom']);
        expect(validateOpenFOAMState(state)).toEqual([]);
    });

    it('propagates a known template id without changing the scaffold', () => {
        const state = createDefaultOpenFOAMState('2d-fftf');
        expect(state.templateId).toBe('2d-fftf');
        expect(state.mesh.cells).toBe(150);
    });

    it('accepts the reactor and fuel reference gallery ids', () => {
        for (const templateId of ['msr', 'htgr', 'sfr', 'generic-pwr', 'triso-benchmark']) {
            const state = createDefaultOpenFOAMState(templateId);
            expect(state.templateId).toBe(templateId);
            expect(validateOpenFOAMState(state)).toEqual([]);
        }
    });
});

describe('validateOpenFOAMState', () => {
    it('round-trips through JSON without findings', () => {
        const original = createDefaultOpenFOAMState();
        const parsed = clone(original);
        expect(parsed).toEqual(original);
        expect(validateOpenFOAMState(parsed)).toEqual([]);
        expect(OPENFOAM_STATE_SCHEMA_VERSION).toBe('0.1.0');
    });

    it('reports mismatched group-vector lengths', () => {
        const state = createDefaultOpenFOAMState();
        state.nuclearData.zones[0].removalXS = [5.0082, 4.0];
        const findings = validateOpenFOAMState(state);
        expect(findings.some((finding) => finding.code === 'openfoam.invalid-nuclear-data')).toBe(true);
    });

    it('reports invalid mesh values', () => {
        const state = createDefaultOpenFOAMState();
        state.mesh.length = 0;
        state.mesh.cells = 0;
        state.mesh.crossSection = [0.1, -0.1];
        const found = codes(state);
        expect(found).toContain('openfoam.invalid-mesh-length');
        expect(found).toContain('openfoam.invalid-mesh-cells');
        expect(found).toContain('openfoam.invalid-mesh-cross-section');
    });

    it('reports invalid run settings', () => {
        const state = createDefaultOpenFOAMState();
        state.run.endTime = 0;
        state.run.deltaT = -1;
        state.run.writeInterval = 0;
        state.run.processes = 0;
        const found = codes(state);
        expect(found).toContain('openfoam.invalid-run-end-time');
        expect(found).toContain('openfoam.invalid-run-delta-t');
        expect(found).toContain('openfoam.invalid-run-write-interval');
        expect(found).toContain('openfoam.invalid-run-processes');
    });

    it('caps guided mesh cells at two million', () => {
        const state = createDefaultOpenFOAMState();
        state.mesh.cells = 2_000_000;
        expect(validateOpenFOAMState(state)).toEqual([]);

        state.mesh.cells = 2_000_001;
        const findings = validateOpenFOAMState(state);
        expect(findings).toEqual([
            expect.objectContaining({
                code: 'openfoam.invalid-mesh-cells',
                path: 'mesh.cells',
                message: 'Mesh cells must be a positive integer up to 2000000.'
            })
        ]);
    });

    it('caps guided processes at 64', () => {
        const state = createDefaultOpenFOAMState();
        state.run.processes = 64;
        expect(validateOpenFOAMState(state)).toEqual([]);

        state.run.processes = 65;
        const findings = validateOpenFOAMState(state);
        expect(findings).toEqual([
            expect.objectContaining({
                code: 'openfoam.invalid-run-processes',
                path: 'run.processes',
                message: 'Choose an integer process count between 1 and 64.'
            })
        ]);
    });

    it('accepts OpenMC provenance with non-empty paths', () => {
        const state = createDefaultOpenFOAMState();
        state.nuclearData.provenance = {
            source: 'openmc',
            statepointPath: '/workspace/openmc/statepoint.100.h5',
            modelDirectory: '/workspace/openmc',
            stateName: 'reference'
        };
        expect(validateOpenFOAMState(state)).toEqual([]);
        expect(clone(state)).toEqual(state);
    });

    it('reports empty provenance paths and an unknown source', () => {
        const state = createDefaultOpenFOAMState();
        state.nuclearData.provenance = {
            source: 'serpent' as 'openmc',
            statepointPath: ' ',
            modelDirectory: '',
            stateName: ''
        };
        const findings = validateOpenFOAMState(state);
        expect(findings.filter((finding) => finding.code === 'openfoam.invalid-nuclear-data')).toHaveLength(4);
        expect(findings.map((finding) => finding.path)).toEqual(
            expect.arrayContaining([
                'nuclearData.provenance.source',
                'nuclearData.provenance.statepointPath',
                'nuclearData.provenance.modelDirectory',
                'nuclearData.provenance.stateName'
            ])
        );
    });

    it('keeps zone checks active when provenance is present', () => {
        const state = createDefaultOpenFOAMState();
        state.nuclearData.provenance = {
            source: 'openmc',
            statepointPath: '/workspace/openmc/statepoint.100.h5',
            modelDirectory: '/workspace/openmc',
            stateName: 'openmc'
        };
        state.nuclearData.zones[0].nuFissionXS = [5.5675, 4.0];
        expect(codes(state)).toContain('openfoam.invalid-nuclear-data');
    });

    it('reports duplicate boundary patches', () => {
        const state = createDefaultOpenFOAMState();
        state.boundaryConditions.push({ patch: 'walls', kind: 'zeroGradient' });
        expect(codes(state)).toContain('openfoam.duplicate-boundary-patch');
    });

    it('reports an unknown solver and template', () => {
        const state = createDefaultOpenFOAMState() as unknown as { solver: string; templateId: string };
        state.solver = 'simpleFoam';
        state.templateId = 'unknown-template';
        const found = codes(state as unknown as OpenFOAMCaseState);
        expect(found).toContain('openfoam.invalid-solver');
        expect(found).toContain('openfoam.invalid-template');
    });

    it('accepts a safe pinned reference run without changing older projects', () => {
        const state = createDefaultOpenFOAMState();
        expect(state.results).toBeUndefined();
        expect(validateOpenFOAMState(state)).toEqual([]);

        state.results = { referenceRunId: '1f0b6a5c-1111-4222-8333-444455556666' };
        expect(validateOpenFOAMState(state)).toEqual([]);
        expect(clone(state)).toEqual(state);

        state.results = {};
        expect(validateOpenFOAMState(state)).toEqual([]);
    });

    it('reports invalid results preferences with one stable code', () => {
        const invalid: unknown[] = [
            null,
            [],
            'run-1',
            { referenceRunId: '' },
            { referenceRunId: '../outside' },
            { referenceRunId: '.hidden' },
            { referenceRunId: 'has space' },
            { referenceRunId: 'a'.repeat(101) },
            { referenceRunId: 42 }
        ];
        for (const results of invalid) {
            const state = createDefaultOpenFOAMState();
            state.results = results as OpenFOAMCaseState['results'];
            const findings = validateOpenFOAMState(state);
            expect(findings.filter((finding) => finding.code === 'openfoam.invalid-results-preferences')).toHaveLength(1);
            expect(findings.find((finding) => finding.code === 'openfoam.invalid-results-preferences')?.path).toBe('results');
        }
    });

    it('validates custom-case results preferences and ignores the external shape', () => {
        const custom = newCustomCase('Custom case');
        expect(customProjectFindings(custom)).toEqual([]);

        custom.results = { referenceRunId: 'run-1' };
        expect(customProjectFindings(custom)).toEqual([]);

        custom.results = { referenceRunId: 'bad id' };
        const found = customProjectFindings(custom);
        expect(found.filter((finding) => finding.code === 'openfoam.invalid-results-preferences')).toHaveLength(1);

        const external = {
            kind: 'external',
            metadata: custom.metadata,
            source: '/workspace/case',
            artifacts: {},
            results: { referenceRunId: 'bad id' }
        } as unknown as OpenFOAMCustomState;
        expect(customProjectFindings(external).some((finding) => finding.code === 'openfoam.invalid-results-preferences')).toBe(false);
    });

    it('accepts a logical toolchain pin and rejects path-like ids', () => {
        const guided = createDefaultOpenFOAMState();
        guided.toolchainId = 'openfoam-v2606-ffn-v2512';
        expect(validateOpenFOAMState(guided)).toEqual([]);
        guided.toolchainId = '../outside/bashrc';
        expect(validateOpenFOAMState(guided).some((finding) => finding.code === 'openfoam.invalid-toolchain-id')).toBe(true);

        const custom = newCustomCase('Custom case');
        custom.toolchainId = 'openfoam-v2606';
        expect(customProjectFindings(custom)).toEqual([]);
        custom.toolchainId = '/absolute/path';
        expect(customProjectFindings(custom).some((finding) => finding.code === 'openfoam.invalid-toolchain-id')).toBe(true);
    });
});
