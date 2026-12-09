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
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
    appendOutputTail,
    buildCfdHandoffArgs,
    buildFitArgs,
    buildGenerateArgs,
    buildHandoffArgs,
    buildHtmArgs,
    buildRunCaseArgs,
    buildRunCaseArgsWithCheckpoint,
    buildRunCaseCheckpointArgs,
    buildValidateArgs,
    cfdWorkingDirectory,
    checkCompoundTransient,
    checkParallelGuards,
    collectFestimRunArtifacts,
    deduplicateCsvContent,
    diagnoseRunFailure,
    FestimBackendServiceImpl,
    toCfdApplyResult,
    toCfdPreviewResult,
    toFitCaseProgress,
    toFitCaseResult,
    toHandoffApplyResult,
    toHandoffPreviewResult,
    toValidationResult
} from './festim-backend-service';
import type { CfdHandoffRequest } from '../common/festim-protocol';
import { createDefaultFestimState } from '../common/festim-state-schema';

const SCRIPT_PATH = '/tmp/festim_service.py';
const VALIDATE_SCRIPT_PATH = '/tmp/validate_festim_case.py';
const REQUEST_PATH = '/tmp/.nuke-festim-run-request-1700000000000-0.json';
const PYTHON = '/env/bin/python';

describe('buildValidateArgs', () => {
    it('routes through the validate driver with a --request file', () => {
        expect(buildValidateArgs(VALIDATE_SCRIPT_PATH, REQUEST_PATH)).toEqual([VALIDATE_SCRIPT_PATH, '--request', REQUEST_PATH]);
    });
});

describe('buildGenerateArgs', () => {
    it('routes through the FESTIM service with a --request file', () => {
        expect(buildGenerateArgs(SCRIPT_PATH, REQUEST_PATH)).toEqual([SCRIPT_PATH, '--request', REQUEST_PATH]);
    });
});

describe('buildHandoffArgs', () => {
    it('routes through the handoff driver with a --request file', () => {
        expect(buildHandoffArgs('/tmp/openmc_handoff.py', REQUEST_PATH)).toEqual(['/tmp/openmc_handoff.py', '--request', REQUEST_PATH]);
    });
});

describe('buildCfdHandoffArgs', () => {
    it('routes through the CFD handoff driver with a --request file', () => {
        expect(buildCfdHandoffArgs('/tmp/cfd_handoff.py', REQUEST_PATH)).toEqual(['/tmp/cfd_handoff.py', '--request', REQUEST_PATH]);
    });
});

describe('cfdWorkingDirectory', () => {
    it('prefers the working directory, then the project directory, then the temp directory', () => {
        expect(
            cfdWorkingDirectory({
                workingDirectory: '/work/dir',
                projectPath: '/project/case.nuke-festim'
            } as CfdHandoffRequest)
        ).toBe(path.resolve('/work/dir'));
        expect(cfdWorkingDirectory({ projectPath: '/project/case.nuke-festim' } as CfdHandoffRequest)).toBe(path.resolve('/project'));
        expect(cfdWorkingDirectory({} as CfdHandoffRequest)).toBe(os.tmpdir());
    });
});

describe('buildFitArgs', () => {
    it('routes through the fitting service with a --request file', () => {
        expect(buildFitArgs('/tmp/tds_fitting.py', REQUEST_PATH)).toEqual(['/tmp/tds_fitting.py', '--request', REQUEST_PATH]);
    });
});

describe('buildHtmArgs', () => {
    it('routes through the h_transport_materials service with a --request file', () => {
        expect(buildHtmArgs('/tmp/htm_service.py', REQUEST_PATH)).toEqual(['/tmp/htm_service.py', '--request', REQUEST_PATH]);
    });
});

describe('fit result normalization', () => {
    it('normalizes a successful fit result and keeps curves/history/artifacts', () => {
        const result = toFitCaseResult({
            success: true,
            status: 'converged',
            objective: 'rmse',
            mode: 'time',
            initialObjective: 10,
            bestObjective: 0.5,
            xLabel: 't (s)',
            parameters: [
                { path: 'reactions.1.eP', initial: 0.9, current: 0.87, best: 0.85, min: 0.7, max: 1.1, fit: true },
                { path: 'materials.1.d0', current: 1e-7, initial: 1e-7, best: 1e-7, min: 1e-7, max: 2e-7, fit: false }
            ],
            history: [{ iteration: 1, objective: 10, parameters: { 'reactions.1.eP': 0.9 } }],
            measuredCurve: [{ x: 0, value: 1 }],
            initialCurve: [{ x: 0, value: 2 }],
            bestCurve: [{ x: 0, value: 1.1 }],
            artifactDirectory: '/tmp/project/fits/20260101T000000Z',
            artifacts: { bestCsv: '/tmp/best.csv' },
            warnings: ['one penalty'],
            elapsedSeconds: 12.5
        });
        expect(result.success).toBe(true);
        expect(result.status).toBe('converged');
        expect(result.parameters).toHaveLength(2);
        expect(result.parameters?.[1].fit).toBe(false);
        expect(result.history?.[0].objective).toBe(10);
        expect(result.bestCurve).toEqual([{ x: 0, value: 1.1 }]);
        expect(result.artifacts?.bestCsv).toBe('/tmp/best.csv');
        expect(result.elapsedSeconds).toBe(12.5);
    });

    it('keeps structured missing-scipy and cancellation statuses', () => {
        const missing = toFitCaseResult({ success: false, limitation: 'missing-scipy', error: 'scipy is not installed' });
        expect(missing.limitation).toBe('missing-scipy');
        const cancelled = toFitCaseResult({ success: false, status: 'cancelled', error: 'Job cancelled.', history: [] });
        expect(cancelled.status).toBe('cancelled');
        expect(cancelled.history).toEqual([]);
    });

    it('maps streamed progress records and unknown jobs', () => {
        const progress = toFitCaseProgress('fit-1', {
            status: 'running',
            evaluation: 4,
            maxEvaluations: 40,
            elapsedSeconds: 8.5,
            bestObjective: 1.2,
            bestParameters: { 'reactions.1.eP': 0.86 },
            latestHistory: { iteration: 4, objective: 1.2, parameters: { 'reactions.1.eP': 0.86 } },
            history: [{ iteration: 4, objective: 1.2, parameters: { 'reactions.1.eP': 0.86 } }]
        });
        expect(progress.jobId).toBe('fit-1');
        expect(progress.evaluation).toBe(4);
        expect(progress.bestParameters?.['reactions.1.eP']).toBe(0.86);
        expect(progress.latestHistory?.iteration).toBe(4);
        const unknown = toFitCaseProgress('missing', {});
        expect(unknown.status).toBe('running');
        expect(unknown.evaluation).toBe(0);
    });
});

describe('toHandoffPreviewResult / toHandoffApplyResult', () => {
    it('normalizes a successful preview result', () => {
        const result = toHandoffPreviewResult({
            success: true,
            findings: [{ id: 'handoff.tritium-preset', severity: 'info', message: 'preset', fix: 'scale it' }],
            modelPyPatch: '# patch\n',
            sourceDescriptors: [{ id: 1, kind: 'particle', value: 1.5 }],
            temperaturePatch: { filename: 'state.h5', name: 'f' },
            changedPaths: []
        });
        expect(result.success).toBe(true);
        expect(result.findings[0].code).toBe('handoff.tritium-preset');
        expect(result.findings[0].suggestion).toBe('scale it');
        expect(result.modelPyPatch).toBe('# patch\n');
        expect(result.sourceDescriptors).toEqual([{ id: 1, kind: 'particle', value: 1.5 }]);
    });

    it('carries spatial mode, mesh tallies, and field results through the RPC', () => {
        const result = toHandoffPreviewResult({
            success: true,
            mode: 'spatial',
            findings: [],
            modelPyPatch: '# patch\n',
            sourceDescriptors: [
                {
                    id: 1,
                    kind: 'particle',
                    spatial: 'checkpoint-field',
                    checkpoint: { filename: 'openmc_source_1_flux.h5', name: 'openmc_source_1', family: 'DG', order: 0 }
                }
            ],
            meshTallies: [{ id: 1, scores: ['flux'], meshType: 'unstructured', supported: true }],
            spatial: { requested: true, applied: true, field: { elementCount: 6, unit: 'atoms/m^3/s' } },
            changedPaths: []
        });
        expect(result.mode).toBe('spatial');
        expect(result.meshTallies).toHaveLength(1);
        expect(result.spatial?.applied).toBe(true);
        expect(result.sourceDescriptors?.[0].checkpoint?.filename).toBe('openmc_source_1_flux.h5');
    });

    it('normalizes an error apply result with empty defaults', () => {
        const result = toHandoffApplyResult({ success: false, error: 'boom' });
        expect(result.success).toBe(false);
        expect(result.error).toBe('boom');
        expect(result.findings).toEqual([]);
        expect(result.modelPyPatch).toBe('');
        expect(result.changedPaths).toEqual([]);
        expect(result.state).toBeUndefined();
    });

    it('carries the updated state from a successful apply', () => {
        const state = createDefaultFestimState();
        state.sources.push({ id: 1, kind: 'particle', name: 'openmc_flux', volumeId: 1, value: 2.5e13, speciesId: 1 });
        state.temperature = [{ id: 1, kind: 'checkpoint', file: 'state.h5', checkpointName: 'f', checkpointTimestamp: 0 }];
        const result = toHandoffApplyResult({
            success: true,
            findings: [],
            modelPyPatch: '# patch\n',
            sourceDescriptors: [{ id: 1, kind: 'particle', value: 2.5e13 }],
            state,
            changedPaths: ['/workspace/model.py', '/workspace/case.patched.nuke-festim']
        });
        expect(result.state).toEqual(state);
        expect(result.state?.sources[0].name).toBe('openmc_flux');
        expect(result.state?.temperature[0].kind).toBe('checkpoint');
        expect(result.changedPaths).toHaveLength(2);
    });
});

describe('toCfdPreviewResult / toCfdApplyResult', () => {
    it('normalizes a successful preview and keeps inspection, fields, patches, and changes', () => {
        const result = toCfdPreviewResult({
            success: true,
            inspection: {
                success: true,
                times: [0, 1],
                regions: ['default'],
                cellType: 'hexahedron',
                cellCount: 8,
                fields: ['T', 'U', 'nut', 'tritProd'],
                patches: [{ name: 'inlet', type: 'patch', tag: 1 }],
                warnings: []
            },
            fields: [{ role: 'velocity', name: 'U', unit: 'm/s', min: 0, max: 0.08, mean: 0.02 }],
            patches: [{ name: 'inlet', type: 'patch', tag: 1 }],
            findings: [{ id: 'cfd.same-mesh', severity: 'info', message: 'same mesh', fix: 'none' }],
            changes: [{ path: 'mesh.0', description: 'use the CFD mesh' }]
        });
        expect(result.success).toBe(true);
        expect(result.inspection?.cellCount).toBe(8);
        expect(result.inspection?.patches[0].tag).toBe(1);
        expect(result.fields[0].role).toBe('velocity');
        expect(result.patches).toHaveLength(1);
        expect(result.findings[0].code).toBe('cfd.same-mesh');
        expect(result.changes).toEqual([{ path: 'mesh.0', description: 'use the CFD mesh' }]);
    });

    it('normalizes an error preview with empty defaults', () => {
        const result = toCfdPreviewResult({
            success: false,
            error: 'foam2dolfinx is not installed',
            findings: [{ id: 'cfd.missing-dependency', severity: 'error', message: 'missing', fix: 'install it' }]
        });
        expect(result.success).toBe(false);
        expect(result.error).toContain('foam2dolfinx');
        expect(result.fields).toEqual([]);
        expect(result.patches).toEqual([]);
        expect(result.changes).toEqual([]);
        expect(result.findings[0].suggestion).toBe('install it');
    });

    it('carries the patched state and artifact paths from a successful apply', () => {
        const state = createDefaultFestimState();
        state.cfd = [
            {
                id: 1,
                casePath: 'case/openfoam.foam',
                sourceTime: 1,
                cellType: 'hexahedron',
                cellCount: 8,
                meshFile: 'case.cfd-mesh.xdmf',
                facetFile: 'case.cfd-facets.xdmf',
                checkpointFile: 'case.cfd-fields.h5',
                fields: { velocity: 'U', temperature: 'T', turbulentViscosity: 'nut', diffusivity: 'D_eff' },
                diffusivity: {
                    materialId: 1,
                    speciesId: 1,
                    turbulentSchmidtNumber: 0.9,
                    stabilizationDelta: 0,
                    includeStabilization: false
                },
                patches: [{ name: 'inlet', type: 'patch', tag: 1 }],
                importedAt: '2026-01-01T00:00:00Z'
            }
        ];
        const result = toCfdApplyResult({
            success: true,
            state,
            meshFile: 'case.cfd-mesh.xdmf',
            facetFile: 'case.cfd-facets.xdmf',
            checkpointFile: 'case.cfd-fields.h5',
            fields: [{ role: 'diffusivity', name: 'D_eff', unit: 'm^2/s', min: 0.1, max: 0.2, mean: 0.15 }],
            findings: [],
            changedPaths: ['cfd.0', 'mesh.0']
        });
        expect(result.state).toEqual(state);
        expect(result.meshFile).toBe('case.cfd-mesh.xdmf');
        expect(result.facetFile).toBe('case.cfd-facets.xdmf');
        expect(result.checkpointFile).toBe('case.cfd-fields.h5');
        expect(result.fields[0].role).toBe('diffusivity');
        expect(result.changedPaths).toEqual(['cfd.0', 'mesh.0']);
    });

    it('normalizes an error apply result with empty defaults', () => {
        const result = toCfdApplyResult({ success: false, error: 'boom' });
        expect(result.success).toBe(false);
        expect(result.error).toBe('boom');
        expect(result.state).toBeUndefined();
        expect(result.fields).toEqual([]);
        expect(result.findings).toEqual([]);
        expect(result.changedPaths).toEqual([]);
        expect(result.meshFile).toBeUndefined();
    });
});

describe('FestimBackendServiceImpl CFD handoff', () => {
    it('reports a missing interpreter before spawning the driver', async () => {
        const service = new FestimBackendServiceImpl();
        (service as unknown as { nukeCoreService: { getPythonCommand: () => Promise<string | undefined> } }).nukeCoreService = {
            getPythonCommand: async () => undefined
        };
        const result = await service.previewCfdHandoff({
            state: createDefaultFestimState(),
            foamFile: '/tmp/missing.foam',
            fields: { velocity: 'U', temperature: 'T', turbulentViscosity: 'nut' },
            diffusivity: {
                materialId: 1,
                speciesId: 1,
                turbulentSchmidtNumber: 0.9,
                stabilizationDelta: 0,
                includeStabilization: false
            }
        });
        expect(result.success).toBe(false);
        expect(result.error).toContain('No Python interpreter');
        expect(result.fields).toEqual([]);
        expect(result.changes).toEqual([]);
    });
});

describe('buildRunCaseArgs', () => {
    it('invokes python directly for a single process', () => {
        expect(buildRunCaseArgs(PYTHON, 'model.py')).toEqual({ command: PYTHON, args: ['model.py'] });
    });

    it('wraps in mpirun for multiple processes', () => {
        expect(buildRunCaseArgs(PYTHON, 'model.py', { processes: 4 })).toEqual({
            command: 'mpirun',
            args: ['-np', '4', PYTHON, 'model.py']
        });
    });

    it('keeps extra args inside the mpirun launch', () => {
        expect(buildRunCaseArgs(PYTHON, 'model.py', { processes: 2 }, ['--seed', '42'])).toEqual({
            command: 'mpirun',
            args: ['-np', '2', PYTHON, 'model.py', '--seed', '42']
        });
    });

    it('builds checkpoint arguments in fixed order', () => {
        expect(buildRunCaseCheckpointArgs({})).toEqual([]);
        expect(
            buildRunCaseCheckpointArgs({
                checkpointFile: 'state.h5',
                checkpointTimestamp: 10,
                checkpointBackend: 'h5py',
                logLevel: 'DEBUG'
            })
        ).toEqual([
            '--checkpoint-file',
            'state.h5',
            '--checkpoint-timestamp',
            '10',
            '--checkpoint-backend',
            'h5py',
            '--log-level',
            'DEBUG'
        ]);
    });

    it('appends checkpoint arguments inside the mpirun launch', () => {
        expect(
            buildRunCaseArgsWithCheckpoint(PYTHON, 'model.py', { processes: 2 }, ['--seed', '42'], { checkpointFile: 'state.bp' })
        ).toEqual({
            command: 'mpirun',
            args: ['-np', '2', PYTHON, 'model.py', '--seed', '42', '--checkpoint-file', 'state.bp']
        });
        expect(buildRunCaseArgsWithCheckpoint(PYTHON, 'model.py', undefined, undefined, { logLevel: 'DEBUG' })).toEqual({
            command: PYTHON,
            args: ['model.py', '--log-level', 'DEBUG']
        });
    });
});

describe('appendOutputTail', () => {
    it('appends short chunks', () => {
        expect(appendOutputTail('abc', 'def')).toBe('abcdef');
    });

    it('keeps only the trailing 1 MB', () => {
        const tail = appendOutputTail('x'.repeat(10), 'y'.repeat(1024 * 1024));
        expect(tail.length).toBe(1024 * 1024);
        expect(tail.endsWith('y'.repeat(100))).toBe(true);
    });
});

describe('toValidationResult', () => {
    it('builds a valid result from empty findings', () => {
        expect(toValidationResult([])).toEqual({ valid: true, issues: [], summary: { errors: 0, warnings: 0, info: 0 } });
    });

    it('maps python findings to schema issues', () => {
        const result = toValidationResult([{ id: 'subdomains.id', severity: 'error', message: 'Id 0.', fix: 'Use a non-zero id.' }]);
        expect(result.valid).toBe(false);
        expect(result.issues[0].code).toBe('subdomains.id');
        expect(result.issues[0].suggestion).toBe('Use a non-zero id.');
        expect(result.summary).toEqual({ errors: 1, warnings: 0, info: 0 });
    });
});

describe('checkCompoundTransient', () => {
    it('allows a steady heat-only case', () => {
        const state = createDefaultFestimState();
        state.heatProblem.push({ id: 1 });
        expect(checkCompoundTransient(state)).toBeUndefined();
    });

    it('keeps the monoblock steady heat handoff', () => {
        const state = createDefaultFestimState();
        state.species.push({ id: 1, name: 'H', mobile: true });
        state.settings.finalTime = 0;
        state.heatProblem.push({ id: 1, handoff: true });
        expect(checkCompoundTransient(state)).toBeUndefined();
    });

    it('still requires transient for a hydrogen heat problem without handoff', () => {
        const state = createDefaultFestimState();
        state.species.push({ id: 1, name: 'H', mobile: true });
        state.heatProblem.push({ id: 1 });
        expect(checkCompoundTransient(state)).toContain('must be set to transient');
    });

    it('still requires transient for a coupled heat + hydrogen case', () => {
        const state = createDefaultFestimState();
        state.species.push({ id: 1, name: 'H', mobile: true });
        state.heatProblem.push({ id: 1 });
        state.coupledProblem.push({ id: 1 });
        expect(checkCompoundTransient(state)).toContain('must be set to transient');
    });
});

describe('checkParallelGuards', () => {
    it('passes serial runs silently', () => {
        expect(checkParallelGuards({}, { processes: 1 })).toEqual({ warnings: [] });
        expect(checkParallelGuards(undefined, undefined)).toEqual({ warnings: [] });
    });

    it('refuses interior manifolds under mpirun with the documented explanation', () => {
        const state = { subdomains: [{ id: 1, kind: 'volume', dim: 0, placement: 'interior' }] };
        const guards = checkParallelGuards(state, { processes: 2 });
        expect(guards.refused).toContain('Interior manifolds');
        expect(guards.refused).toContain('initialise() raises an error under mpirun');
    });

    it('allows boundary manifolds under mpirun', () => {
        const state = { subdomains: [{ id: 1, kind: 'volume', dim: 1, placement: 'exterior' }] };
        expect(checkParallelGuards(state, { processes: 2 }).refused).toBe(undefined);
    });

    it('warns about Profile1D truncation and per-rank CSV duplication', () => {
        const state = {
            subdomains: [],
            exports: [
                { id: 1, kind: 'Profile1D', speciesId: 1 },
                { id: 2, kind: 'TotalVolume', filename: 'inventory.csv' }
            ]
        };
        const guards = checkParallelGuards(state, { processes: 4 });
        expect(guards.refused).toBe(undefined);
        expect(guards.warnings.some((warning) => warning.includes('Profile1DExport'))).toBe(true);
        expect(guards.warnings.some((warning) => warning.includes('canonical'))).toBe(true);
    });
});

describe('deduplicateCsvContent', () => {
    it('folds repeated blocks to the first copy', () => {
        const rowBlock = 't(s),Total\n0,1\n1,2\n';
        const duplicated = rowBlock + rowBlock + rowBlock;
        const result = deduplicateCsvContent(duplicated);
        expect(result.content).toBe(rowBlock);
        expect(result.removedLines).toBe(6);
    });

    it('leaves non-duplicated content unchanged', () => {
        const text = 't(s),Total\n0,1\n1,2\n';
        expect(deduplicateCsvContent(text)).toEqual({ content: text, removedLines: 0 });
        expect(deduplicateCsvContent('header\n')).toEqual({ content: 'header\n', removedLines: 0 });
    });
});

describe('collectFestimRunArtifacts', () => {
    it('keeps only artifacts written at or after the run start', () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'festim-artifacts-'));
        try {
            const oldFile = path.join(directory, 'old.csv');
            const newFile = path.join(directory, 'new.csv');
            fs.writeFileSync(oldFile, 'old\n');
            fs.writeFileSync(newFile, 'new\n');
            const oldTime = new Date(Date.now() - 60_000);
            fs.utimesSync(oldFile, oldTime, oldTime);
            const artifacts = collectFestimRunArtifacts(directory, Date.now() - 30_000);
            expect(artifacts).toEqual([path.resolve(newFile)]);
        } finally {
            fs.rmSync(directory, { recursive: true, force: true });
        }
    });

    it('collects VTX .bp directories as single artifacts', () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'festim-artifacts-'));
        try {
            fs.writeFileSync(path.join(directory, 'inventory.csv'), 't(s),value\n0,1\n');
            const vtx = path.join(directory, 'tritium.bp');
            fs.mkdirSync(vtx);
            fs.writeFileSync(path.join(vtx, 'data.0.bp'), 'payload');
            const artifacts = collectFestimRunArtifacts(directory);
            expect(artifacts).toEqual([path.resolve(path.join(directory, 'inventory.csv')), path.resolve(vtx)]);
        } finally {
            fs.rmSync(directory, { recursive: true, force: true });
        }
    });

    it('keeps a VTX .bp directory only when its contents were written by the run', () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'festim-artifacts-'));
        try {
            const vtx = path.join(directory, 'tritium.bp');
            fs.mkdirSync(vtx);
            const inner = path.join(vtx, 'data.0.bp');
            fs.writeFileSync(inner, 'old');
            const oldTime = new Date(Date.now() - 60_000);
            fs.utimesSync(inner, oldTime, oldTime);
            fs.utimesSync(vtx, oldTime, oldTime);
            expect(collectFestimRunArtifacts(directory, Date.now() - 30_000)).toEqual([]);

            fs.writeFileSync(inner, 'new');
            expect(collectFestimRunArtifacts(directory, Date.now() - 30_000)).toEqual([path.resolve(vtx)]);
        } finally {
            fs.rmSync(directory, { recursive: true, force: true });
        }
    });
});

describe('FestimBackendServiceImpl.runCase', () => {
    it('maps a missing interpreter to an actionable error', async () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'festim-run-'));
        try {
            const service = new FestimBackendServiceImpl();
            const result = await service.runCase({
                workingDirectory: directory,
                scriptPath: path.join(directory, 'model.py'),
                pythonCommand: path.join(directory, 'missing-python'),
                mpi: { processes: 1 }
            });
            expect(result.success).toBe(false);
            expect(result.error).toContain('Python interpreter not found');
            expect(result.error).not.toContain('spawn ENOENT');
        } finally {
            fs.rmSync(directory, { recursive: true, force: true });
        }
    });
});

describe('FestimBackendServiceImpl.saveProject', () => {
    it('writes a versioned .nuke-festim project file', async () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'festim-project-'));
        try {
            const projectPath = path.join(directory, 'case.nuke-festim');
            const state = createDefaultFestimState();
            state.metadata.name = 'UI test case';
            const service = new FestimBackendServiceImpl();
            const result = await service.saveProject({ projectPath, state });
            expect(result.success).toBe(true);
            const written = JSON.parse(fs.readFileSync(projectPath, 'utf-8')) as {
                version: string;
                state: { metadata: { name: string } };
            };
            expect(written.version).toBe('0.1.0');
            expect(written.state.metadata.name).toBe('UI test case');
        } finally {
            fs.rmSync(directory, { recursive: true, force: true });
        }
    });
});

describe('diagnoseRunFailure', () => {
    it('maps SNES divergence and zero solutions onto the playbook', () => {
        expect(diagnoseRunFailure('SNES error: Newton solve diverged').join(' ')).toContain('Reduce the timestep');
        expect(diagnoseRunFailure('Converged in 0 iterations; solution is zero everywhere').join(' ')).toContain('1e10');
        expect(diagnoseRunFailure("AttributeError: module 'festim' has no attribute 'InterfaceReaction'").join(' ')).toContain(
            'InterfaceReaction'
        );
        expect(diagnoseRunFailure('Process exited with code 1')).toEqual([]);
    });
});
