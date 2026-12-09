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
import type { FfnOpenMcHandoffRequest } from '../common/openfoam-studio-protocol';
import { createDefaultOpenFOAMState } from '../common/openfoam-state-schema';
import {
    appendOutputTail,
    buildFfnArgs,
    MAX_CAPTURED_OUTPUT_CHARS,
    OpenFOAMBackendServiceImpl,
    toFfnBuildResult,
    toFfnEnvironmentStatus,
    toFfnOpenMcApplyResult,
    toFfnOpenMcPreviewResult,
    toFfnRunResult,
    toFfnSolverCatalogResult,
    toFfnSummaryResult,
    toFfnTemplateCatalogResult,
    toFindings
} from './openfoam-backend-service';

const SCRIPT_PATH = '/tmp/ffn_service.py';
const REQUEST_PATH = '/tmp/.nuke-openfoam-build-request-1700000000000-0.json';
const HANDOFF_REQUEST: FfnOpenMcHandoffRequest = {
    projectFile: '/tmp/workspace/guided.nuke-openfoam',
    statepointPath: '/tmp/workspace/statepoint.10.h5',
    modelDirectory: '/tmp/workspace/openmc',
    energyGroups: [0, 0.625, 20e6],
    delayedGroups: [1, 2, 3, 4, 5, 6],
    zones: [{ domain: 'Fuel', zone: 'fuel', fuelFraction: 1 }]
};

class MissingScriptService extends OpenFOAMBackendServiceImpl {
    protected override resolveScript(): string | undefined {
        return undefined;
    }
}

function missingInterpreterService(): OpenFOAMBackendServiceImpl {
    const service = new OpenFOAMBackendServiceImpl();
    (service as unknown as { nukeCoreService: { getPythonCommand: () => Promise<string | undefined> } }).nukeCoreService = {
        getPythonCommand: async () => undefined
    };
    return service;
}

describe('buildFfnArgs', () => {
    it('routes through the FFN service with a --request file', () => {
        expect(buildFfnArgs(SCRIPT_PATH, REQUEST_PATH)).toEqual([SCRIPT_PATH, '--request', REQUEST_PATH]);
    });
});

describe('appendOutputTail', () => {
    it('keeps only the trailing capture window', () => {
        const oversized = 'a'.repeat(MAX_CAPTURED_OUTPUT_CHARS + 10);
        expect(appendOutputTail('', oversized)).toHaveLength(MAX_CAPTURED_OUTPUT_CHARS);
        expect(appendOutputTail('head', 'tail')).toBe('headtail');
    });
});

describe('toFindings', () => {
    it('normalizes findings and defaults unknown severities to error', () => {
        const findings = toFindings([
            { severity: 'warning', code: 'openfoam.missing-mpi', message: 'mpirun missing', suggestion: 'Install MPI' },
            { severity: 'debug', code: 'openfoam.note', message: 'note', path: 'run.processes' },
            { code: 42 }
        ]);
        expect(findings).toEqual([
            { severity: 'warning', code: 'openfoam.missing-mpi', message: 'mpirun missing', suggestion: 'Install MPI' },
            { severity: 'error', code: 'openfoam.note', message: 'note', path: 'run.processes' }
        ]);
    });
});

describe('toFfnEnvironmentStatus', () => {
    it('preserves availability, versions, missing labels, and findings', () => {
        const status = toFfnEnvironmentStatus({
            success: true,
            ready: false,
            pythonCommand: '/env/bin/python',
            ffnAvailable: true,
            ffnVersion: 'v2512',
            openfoamAvailable: false,
            openfoamVersion: 'v2406',
            openfoamFlavour: 'esi',
            solverAvailable: false,
            foamlibAvailable: true,
            foamlibVersion: '1.0.0',
            mpiAvailable: true,
            missing: ['OpenFOAM v2606', 'GeN-Foam'],
            findings: [{ severity: 'error', code: 'openfoam.mismatch-openfoam', message: 'wrong OpenFOAM' }]
        });
        expect(status).toMatchObject({
            success: true,
            ready: false,
            pythonCommand: '/env/bin/python',
            ffnAvailable: true,
            ffnVersion: 'v2512',
            openfoamAvailable: false,
            openfoamVersion: 'v2406',
            openfoamFlavour: 'esi',
            solverAvailable: false,
            foamlibAvailable: true,
            foamlibVersion: '1.0.0',
            mpiAvailable: true,
            missing: ['OpenFOAM v2606', 'GeN-Foam']
        });
        expect(status.findings[0].code).toBe('openfoam.mismatch-openfoam');
    });

    it('defaults missing arrays for malformed results', () => {
        expect(toFfnEnvironmentStatus(undefined)).toMatchObject({
            success: false,
            ready: false,
            missing: [],
            findings: []
        });
    });
});

describe('toFfnBuildResult', () => {
    it('preserves the built state, paths, files, and findings', () => {
        const state = createDefaultOpenFOAMState();
        const result = toFfnBuildResult({
            success: true,
            state,
            projectFile: '/workspace/guided.nuke-openfoam',
            caseDirectory: '/workspace/guided',
            files: ['/workspace/guided/system/controlDict'],
            findings: [{ severity: 'info', code: 'openfoam.built', message: 'case written' }]
        });
        expect(result.success).toBe(true);
        expect(result.state?.templateId).toBe('slab-1d-1g');
        expect(result.projectFile).toBe('/workspace/guided.nuke-openfoam');
        expect(result.caseDirectory).toBe('/workspace/guided');
        expect(result.files).toEqual(['/workspace/guided/system/controlDict']);
        expect(result.findings[0].severity).toBe('info');
    });
});

describe('toFfnRunResult', () => {
    it('preserves k-eff, power, log tail, artifacts, and findings', () => {
        const result = toFfnRunResult({
            success: true,
            keff: 1.0021,
            power: 1.5e9,
            logFile: '/workspace/guided/log.GeN-Foam',
            logTail: 'Time = 1\nkeff = 1.0021',
            artifacts: ['/workspace/guided', '/workspace/guided/log.GeN-Foam'],
            findings: [{ severity: 'warning', code: 'openfoam.missing-mpi', message: 'mpirun missing' }]
        });
        expect(result).toMatchObject({
            success: true,
            keff: 1.0021,
            power: 1.5e9,
            logFile: '/workspace/guided/log.GeN-Foam',
            logTail: 'Time = 1\nkeff = 1.0021',
            artifacts: ['/workspace/guided', '/workspace/guided/log.GeN-Foam']
        });
        expect(result.findings).toHaveLength(1);
    });

    it('drops non-finite numbers and defaults a missing log tail', () => {
        const result = toFfnRunResult({ success: false, keff: Number.NaN, artifacts: 'nope' });
        expect(result.keff).toBeUndefined();
        expect(result.logTail).toBe('');
        expect(result.artifacts).toEqual([]);
    });
});

describe('toFfnSummaryResult', () => {
    it('keeps finite residual rows only', () => {
        const result = toFfnSummaryResult({
            success: true,
            keff: 1.0,
            residuals: [{ label: 'flux0', value: 1e-5 }, { label: 'bad', value: '1e-5' }, { value: 1 }],
            artifacts: ['/workspace/guided/log.GeN-Foam'],
            findings: []
        });
        expect(result.keff).toBe(1.0);
        expect(result.residuals).toEqual([{ label: 'flux0', value: 1e-5 }]);
        expect(result.artifacts).toEqual(['/workspace/guided/log.GeN-Foam']);
    });
});

describe('toFfnOpenMcPreviewResult', () => {
    it('keeps zone ranges, group echoes, and findings', () => {
        const result = toFfnOpenMcPreviewResult({
            success: true,
            stateName: 'openmc',
            energyGroups: [0, 0.625, 20e6],
            precGroups: [1, 2, 3, 4, 5, 6],
            zones: [
                {
                    zone: 'fuel',
                    fuelFraction: 1,
                    energyGroups: 2,
                    precGroups: 6,
                    removalXS: { min: 2.8, max: 21.9, mean: 12.4 },
                    nuFissionXS: { min: 1.9, max: 38.5, mean: 20.2 },
                    diffusionCoefficient: { min: 0.005, max: 0.009, mean: 0.007 }
                },
                { zone: 'water', fuelFraction: 0, energyGroups: 2, precGroups: 6 },
                { zone: '', fuelFraction: 1, energyGroups: 2, precGroups: 6 },
                { zone: 'bad', fuelFraction: '1', energyGroups: 2, precGroups: 6 }
            ],
            findings: [{ severity: 'warning', code: 'openfoam.openmc-summary', message: 'model fallback' }]
        });
        expect(result.success).toBe(true);
        expect(result.stateName).toBe('openmc');
        expect(result.energyGroups).toEqual([0, 0.625, 20e6]);
        expect(result.precGroups).toEqual([1, 2, 3, 4, 5, 6]);
        expect(result.zones).toHaveLength(2);
        expect(result.zones[0]).toMatchObject({
            zone: 'fuel',
            fuelFraction: 1,
            energyGroups: 2,
            precGroups: 6,
            removalXS: { min: 2.8, max: 21.9, mean: 12.4 }
        });
        expect(result.zones[1].removalXS).toBeUndefined();
        expect(result.findings[0].code).toBe('openfoam.openmc-summary');
    });

    it('drops malformed group vectors and partial ranges', () => {
        const result = toFfnOpenMcPreviewResult({
            success: false,
            energyGroups: [0, Number.NaN],
            zones: [{ zone: 'fuel', fuelFraction: 1, energyGroups: 2, precGroups: 6, removalXS: { min: 1, max: 2 } }]
        });
        expect(result.energyGroups).toBeUndefined();
        expect(result.zones[0].removalXS).toBeUndefined();
        expect(result.findings).toEqual([]);
    });
});

describe('toFfnOpenMcApplyResult', () => {
    it('preserves the patched state, paths, zones, and findings', () => {
        const state = createDefaultOpenFOAMState();
        state.nuclearData.provenance = {
            source: 'openmc',
            statepointPath: '/workspace/statepoint.10.h5',
            modelDirectory: '/workspace/openmc',
            stateName: 'reference'
        };
        const result = toFfnOpenMcApplyResult({
            success: true,
            state,
            projectFile: '/workspace/guided.nuke-openfoam',
            patchedProjectFile: '/workspace/guided.openmc.nuke-openfoam',
            zones: [{ zone: 'fuel', fuelFraction: 1, energyGroups: 2, precGroups: 6 }],
            findings: [{ severity: 'info', code: 'openfoam.openmc-handoff-applied', message: 'written' }],
            changedPaths: ['/workspace/guided.openmc.nuke-openfoam']
        });
        expect(result.success).toBe(true);
        expect(result.state?.nuclearData.provenance?.statepointPath).toBe('/workspace/statepoint.10.h5');
        expect(result.projectFile).toBe('/workspace/guided.nuke-openfoam');
        expect(result.patchedProjectFile).toBe('/workspace/guided.openmc.nuke-openfoam');
        expect(result.zones).toHaveLength(1);
        expect(result.changedPaths).toEqual(['/workspace/guided.openmc.nuke-openfoam']);
        expect(result.findings[0].severity).toBe('info');
    });

    it('defaults a malformed result to a failed empty apply', () => {
        const result = toFfnOpenMcApplyResult(undefined);
        expect(result).toMatchObject({ success: false, zones: [], findings: [], changedPaths: [] });
        expect(result.state).toBeUndefined();
    });
});

describe('toFfnSolverCatalogResult', () => {
    it('keeps known solver kinds and drops malformed entries', () => {
        const result = toFfnSolverCatalogResult({
            success: true,
            solvers: [
                {
                    id: 'diffusionNeutronics',
                    label: 'Diffusion neutronics',
                    kind: 'neutronics',
                    description: 'Multi-group diffusion',
                    available: true
                },
                { id: 'unknown', label: 'Unknown', kind: 'other', description: '', available: false }
            ],
            findings: []
        });
        expect(result.success).toBe(true);
        expect(result.solvers).toHaveLength(1);
        expect(result.solvers[0].id).toBe('diffusionNeutronics');
    });
});

describe('toFfnTemplateCatalogResult', () => {
    it('keeps guided, reactor, and fuel templates', () => {
        const result = toFfnTemplateCatalogResult({
            success: true,
            templates: [
                {
                    id: 'slab-1d-1g',
                    name: 'Guided 1D slab',
                    kind: 'guided',
                    description: 'One group',
                    buildable: true,
                    solver: 'GeN-Foam',
                    reference: 'foamForNuclear guided reactor slab'
                },
                { id: 'bad', name: 'Bad', kind: 'other', description: '', buildable: false, solver: '' }
            ],
            findings: []
        });
        expect(result.templates).toHaveLength(1);
        expect(result.templates[0]).toMatchObject({ id: 'slab-1d-1g', kind: 'guided', buildable: true });
    });
});

describe('backend failures', () => {
    it('reports a missing FFN service script before spawning', async () => {
        const service = new MissingScriptService();
        const environment = await service.checkEnvironment();
        expect(environment.success).toBe(false);
        expect(environment.ready).toBe(false);
        expect(environment.error).toContain('script not found');
        expect(environment.findings[0].code).toBe('openfoam.missing-service');
        expect(environment.missing).toContain('OpenFOAM bridge');

        const build = await service.buildCase({
            outputDirectory: '/tmp/workspace',
            projectName: 'guided',
            templateId: 'slab-1d-1g',
            parameters: {}
        });
        expect(build.success).toBe(false);
        expect(build.files).toEqual([]);
        expect(build.findings[0].code).toBe('openfoam.missing-service');

        const run = await service.runCase({ projectFile: '/tmp/workspace/guided.nuke-openfoam' });
        expect(run.success).toBe(false);
        expect(run.logTail).toBe('');
        expect(run.artifacts).toEqual([]);

        const summary = await service.summarizeResults({ caseDirectory: '/tmp/workspace/guided' });
        expect(summary.success).toBe(false);
        expect(summary.artifacts).toEqual([]);

        const preview = await service.previewOpenMcNuclearData(HANDOFF_REQUEST);
        expect(preview.success).toBe(false);
        expect(preview.zones).toEqual([]);
        expect(preview.findings[0].code).toBe('openfoam.missing-service');

        const applied = await service.applyOpenMcNuclearData(HANDOFF_REQUEST);
        expect(applied.success).toBe(false);
        expect(applied.zones).toEqual([]);
        expect(applied.changedPaths).toEqual([]);
        expect(applied.findings[0].code).toBe('openfoam.missing-service');
    });

    it('reports a missing interpreter before spawning', async () => {
        const service = missingInterpreterService();
        const environment = await service.checkEnvironment();
        expect(environment.success).toBe(false);
        expect(environment.error).toContain('No Python interpreter');
        expect(environment.findings[0].code).toBe('openfoam.missing-python');
        expect(environment.missing).toContain('Python interpreter');

        const build = await service.buildCase({
            outputDirectory: '/tmp/workspace',
            projectName: 'guided',
            templateId: 'slab-1d-1g',
            parameters: {}
        });
        expect(build.success).toBe(false);
        expect(build.findings[0].code).toBe('openfoam.missing-python');

        const run = await service.runCase({ projectFile: '/tmp/workspace/guided.nuke-openfoam' });
        expect(run.findings[0].code).toBe('openfoam.missing-python');

        const summary = await service.summarizeResults({ caseDirectory: '/tmp/workspace/guided' });
        expect(summary.findings[0].code).toBe('openfoam.missing-python');

        const preview = await service.previewOpenMcNuclearData(HANDOFF_REQUEST);
        expect(preview.findings[0].code).toBe('openfoam.missing-python');

        const applied = await service.applyOpenMcNuclearData(HANDOFF_REQUEST);
        expect(applied.findings[0].code).toBe('openfoam.missing-python');
    });
});
