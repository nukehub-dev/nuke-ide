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

import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { FfnOpenMcHandoffRequest } from '../common/openfoam-studio-protocol';
import { benchmarkChannelPreset } from '../common/openfoam-benchmark-preset';
import { createDefaultOpenFOAMState } from '../common/openfoam-state-schema';
import {
    appendOutputTail,
    buildFfnArgs,
    buildFfnStreamArgs,
    buildShellInvocation,
    FfnStreamCollector,
    MAX_CAPTURED_OUTPUT_CHARS,
    MAX_STREAM_EVENTS,
    OPENFOAM_MESH_ARTIFACT_MAX_BYTES,
    OpenFOAMBackendServiceImpl,
    ownsOpenFOAMMeshArtifact,
    ownsOpenFOAMRegionalMeshArtifact,
    parseFfnStreamLine,
    toFfnBuildResult,
    toFfnCancelRunResult,
    toFfnEnvironmentStatus,
    toFfnOpenMcApplyResult,
    toFfnOpenMcDomainsResult,
    toFfnOpenMcPreviewResult,
    toFfnRunEvent,
    toFfnRunResult,
    toFfnSampleMeasurements,
    toFfnSolverCatalogResult,
    toFfnStreamEventsResult,
    toFfnStreamStartResult,
    toFfnSummaryResult,
    resolveRunTimeoutSeconds,
    toFfnTemplateCatalogResult,
    toFindings,
    toOpenFOAMRemoteResult,
    validateBashrcPath,
    validatePythonCommand
} from './openfoam-backend-service';
import { finishSavedRun, listSavedRuns, prepareRestartRun, prepareSavedRun, readRemoteAttempt } from './openfoam-run-store';
import { remoteProfileProblem } from '../common/openfoam-custom-state';
import { compareSweepVerification, prepareSweepAttempt } from './openfoam-sweep-store';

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

class ResolvedScriptService extends OpenFOAMBackendServiceImpl {
    protected override resolveScript(): string | undefined {
        return SCRIPT_PATH;
    }
}

class InstallerLookupService extends OpenFOAMBackendServiceImpl {
    protected override resolveInstallerScript(): string | undefined {
        return '/repo/extensions/openfoam-studio/python/install_openfoam_toolchain.sh';
    }
}

function installerLookupService(getPythonCommand: () => Promise<string | undefined>): OpenFOAMBackendServiceImpl {
    const service = new InstallerLookupService();
    (service as unknown as { nukeCoreService: { getPythonCommand: typeof getPythonCommand } }).nukeCoreService = { getPythonCommand };
    return service;
}

function resolvedScriptService(): OpenFOAMBackendServiceImpl {
    const service = new ResolvedScriptService();
    (service as unknown as { nukeCoreService: { getPythonCommand: () => Promise<string> } }).nukeCoreService = {
        getPythonCommand: async () => '/env/bin/python'
    };
    return service;
}

describe('ownsOpenFOAMMeshArtifact', () => {
    it('accepts one mesh.vtk directly inside a case owned by the project builds root', () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-mesh-'));
        const project = path.join(directory, 'channel.nuke-openfoam');
        const caseDirectory = path.join(directory, 'channel.builds', 'case-owned');
        const artifact = path.join(caseDirectory, 'mesh.vtk');
        fs.mkdirSync(caseDirectory, { recursive: true });
        fs.writeFileSync(artifact, 'vtk');
        try {
            expect(ownsOpenFOAMMeshArtifact(project, artifact)).toBe(true);
            expect(ownsOpenFOAMMeshArtifact(project, artifact, 1)).toBe(false);
            expect(ownsOpenFOAMMeshArtifact(project, path.join(caseDirectory, 'other.vtk'))).toBe(false);
            expect(ownsOpenFOAMMeshArtifact(project, path.join(directory, 'mesh.vtk'))).toBe(false);
            expect(ownsOpenFOAMMeshArtifact(path.join(directory, 'other.nuke-openfoam'), artifact)).toBe(false);
            expect(ownsOpenFOAMMeshArtifact(project, path.join(directory, 'channel.builds', 'case-owned', 'nested', 'mesh.vtk'))).toBe(
                false
            );
        } finally {
            fs.rmSync(directory, { recursive: true, force: true });
        }
    });

    it('rejects a symbolic-link case directory or oversized artifact', () => {
        if (process.platform === 'win32') {
            return;
        }
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-mesh-'));
        const project = path.join(directory, 'channel.nuke-openfoam');
        const root = path.join(directory, 'channel.builds');
        const realCase = path.join(directory, 'real-case');
        fs.mkdirSync(root, { recursive: true });
        fs.mkdirSync(realCase, { recursive: true });
        fs.writeFileSync(path.join(realCase, 'mesh.vtk'), 'vtk');
        fs.symlinkSync(realCase, path.join(root, 'case-link'), 'dir');
        try {
            expect(ownsOpenFOAMMeshArtifact(project, path.join(root, 'case-link', 'mesh.vtk'))).toBe(false);
            expect(OPENFOAM_MESH_ARTIFACT_MAX_BYTES).toBe(256 * 1024 * 1024);
        } finally {
            fs.rmSync(directory, { recursive: true, force: true });
        }
    });
});

describe('ownsOpenFOAMRegionalMeshArtifact', () => {
    it('accepts primary and solid region artifacts inside one owned case', () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-regional-mesh-'));
        const project = path.join(directory, 'channel.nuke-openfoam');
        const caseDirectory = path.join(directory, 'channel.builds', 'case-owned');
        const fluid = path.join(caseDirectory, 'mesh.vtk');
        const solid = path.join(caseDirectory, 'mesh.solid.vtk');
        fs.mkdirSync(caseDirectory, { recursive: true });
        fs.writeFileSync(fluid, 'vtk');
        fs.writeFileSync(solid, 'vtk');
        try {
            expect(ownsOpenFOAMRegionalMeshArtifact(project, fluid)).toBe(true);
            expect(ownsOpenFOAMRegionalMeshArtifact(project, solid)).toBe(true);
            expect(ownsOpenFOAMRegionalMeshArtifact(project, solid, 1)).toBe(false);
            expect(ownsOpenFOAMRegionalMeshArtifact(project, path.join(caseDirectory, 'mesh.other.vtk'))).toBe(false);
            expect(ownsOpenFOAMRegionalMeshArtifact(project, path.join(caseDirectory, 'other.vtk'))).toBe(false);
            expect(ownsOpenFOAMRegionalMeshArtifact(project, path.join(directory, 'mesh.solid.vtk'))).toBe(false);
        } finally {
            fs.rmSync(directory, { recursive: true, force: true });
        }
    });
});

describe('buildFfnArgs', () => {
    it('routes through the FFN service with a --request file', () => {
        expect(buildFfnArgs(SCRIPT_PATH, REQUEST_PATH)).toEqual([SCRIPT_PATH, '--request', REQUEST_PATH]);
    });

    it('adds --stream for streaming jobs', () => {
        expect(buildFfnStreamArgs(SCRIPT_PATH, REQUEST_PATH)).toEqual([SCRIPT_PATH, '--request', REQUEST_PATH, '--stream']);
    });
});

describe('buildShellInvocation', () => {
    it('keeps the plain interpreter when no source script is configured', () => {
        expect(buildShellInvocation('/env/bin/python', ['service.py', '--request', REQUEST_PATH], '   ')).toEqual({
            command: '/env/bin/python',
            args: ['service.py', '--request', REQUEST_PATH]
        });
    });

    it('wraps a validated source script as argv data', () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-bashrc-'));
        const bashrc = path.join(directory, 'tree $(not-a-command) ;', 'etc', 'bashrc');
        fs.mkdirSync(path.dirname(bashrc), { recursive: true });
        fs.writeFileSync(bashrc, 'export WM_PROJECT_VERSION=v2606\n');
        try {
            expect(buildShellInvocation('/env/bin/python', ['service.py'], bashrc)).toEqual({
                command: '/bin/bash',
                args: [
                    '-lc',
                    'bashrc="$1"; shift; bridge=("$@"); set --; ' +
                        'source "$bashrc" || { printf "%s\\n" "nuke-openfoam-source-failed" >&2; exit 97; }; ' +
                        'exec "${bridge[@]}"',
                    'openfoam-studio',
                    bashrc,
                    '/env/bin/python',
                    'service.py'
                ]
            });
        } finally {
            fs.rmSync(directory, { recursive: true, force: true });
        }
    });

    it('does not leak the bridge argv into the sourced script', async () => {
        if (process.platform === 'win32') {
            return;
        }
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-bashrc-'));
        const bashrc = path.join(directory, 'etc', 'bashrc');
        fs.mkdirSync(path.dirname(bashrc), { recursive: true });
        // OpenFOAM's etc/bashrc reads the caller's positional parameters. The
        // wrapper must isolate them or the source script stalls; this fixture
        // records the count before the bridge command runs.
        fs.writeFileSync(bashrc, 'printf "positional:%s\\n" "$#"\n');
        try {
            const invocation = buildShellInvocation('/bin/echo', ['bridge-ok'], bashrc);
            expect(invocation).toBeDefined();
            const { spawnSync } = await import('child_process');
            const result = spawnSync(invocation!.command, invocation!.args, { encoding: 'utf-8' });
            expect(result.status).toBe(0);
            expect(result.stdout).toBe('positional:0\nbridge-ok\n');
        } finally {
            fs.rmSync(directory, { recursive: true, force: true });
        }
    });

    it('rejects missing, empty, and non-file source scripts', () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-bashrc-'));
        const etc = path.join(directory, 'etc');
        fs.mkdirSync(etc, { recursive: true });
        const empty = path.join(etc, 'bashrc');
        fs.writeFileSync(empty, '');
        try {
            const missing = path.join(directory, 'missing-tree', 'etc', 'bashrc');
            expect(buildShellInvocation('python', [], missing)).toBeUndefined();
            expect(validateBashrcPath(missing).error).toContain('does not exist');
            expect(buildShellInvocation('python', [], empty)).toBeUndefined();
            expect(validateBashrcPath(empty).error).toContain('empty');
            expect(buildShellInvocation('python', [], directory)).toBeUndefined();
            expect(validateBashrcPath(directory).error).toContain('regular file');
        } finally {
            fs.rmSync(directory, { recursive: true, force: true });
        }
    });

    it('rejects a non-canonical source script outside an etc/bashrc layout', () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-bashrc-'));
        const arbitrary = path.join(directory, 'evil.sh');
        fs.writeFileSync(arbitrary, 'export WM_PROJECT_VERSION=v2606\n');
        const wrongName = path.join(directory, 'etc', 'bashrc.sh');
        fs.mkdirSync(path.dirname(wrongName), { recursive: true });
        fs.writeFileSync(wrongName, 'export WM_PROJECT_VERSION=v2606\n');
        try {
            expect(buildShellInvocation('python', [], arbitrary)).toBeUndefined();
            expect(validateBashrcPath(arbitrary).error).toContain('etc/bashrc');
            expect(validateBashrcPath(wrongName).error).toContain('etc/bashrc');
        } finally {
            fs.rmSync(directory, { recursive: true, force: true });
        }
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
            openmcAvailable: true,
            openmcVersion: '0.15.2',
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
            openmcAvailable: true,
            openmcVersion: '0.15.2',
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

    it('keeps a valid runtime observation and drops an unsafe one', () => {
        const runtimeObservation = {
            version: 1,
            source: 'bridge',
            capturedAt: '2026-12-09T10:00:00.000Z',
            solverDistribution: { status: 'observed', value: 'esi' },
            solverVersion: { status: 'observed', value: 'v2606' },
            pythonBridge: {
                pythonVersion: { status: 'observed', value: '3.13.5' },
                ffnVersion: { status: 'unavailable', reason: 'not-reported' }
            }
        };
        expect(toFfnRunResult({ success: true, runtimeObservation }).runtimeObservation).toEqual(runtimeObservation);
        expect(
            toFfnRunResult({
                success: true,
                runtimeObservation: { ...runtimeObservation, solverVersion: { status: 'observed', value: '/home/alice' } }
            }).runtimeObservation?.solverVersion
        ).toEqual({ status: 'unavailable', reason: 'record-partial' });
        expect(
            toFfnRunResult({ success: true, runtimeObservation: { ...runtimeObservation, capturedAt: 'nope' } }).runtimeObservation
        ).toBeUndefined();
    });
});

describe('parseFfnStreamLine', () => {
    it('accepts one JSON object line and rejects chatter', () => {
        expect(parseFfnStreamLine('{"type":"progress","time":1}')).toEqual({ type: 'progress', time: 1 });
        expect(parseFfnStreamLine('Time = 1')).toBeUndefined();
        expect(parseFfnStreamLine('{"type":')).toBeUndefined();
        expect(parseFfnStreamLine('[1,2,3]')).toBeUndefined();
    });
});

describe('toFfnRunEvent', () => {
    it('normalizes progress, residual, and bounded log lines', () => {
        const event = toFfnRunEvent(
            {
                type: 'progress',
                phase: 'running',
                time: 12.5,
                residual: { label: 'flux0', value: 1e-5 },
                line: 'x'.repeat(2000)
            },
            7
        );
        expect(event).toMatchObject({
            type: 'progress',
            sequence: 7,
            phase: 'running',
            time: 12.5,
            residual: { label: 'flux0', value: 1e-5 }
        });
        expect(event?.line).toHaveLength(500);
    });

    it('drops unknown event types and non-finite numbers', () => {
        expect(toFfnRunEvent({ type: 'other' }, 1)).toBeUndefined();
        const event = toFfnRunEvent({ type: 'progress', time: Number.NaN, keff: 1.01 }, 1);
        expect(event?.time).toBeUndefined();
        expect(event?.keff).toBe(1.01);
    });
});

describe('FfnStreamCollector', () => {
    it('assigns increasing sequences and reports terminal results', () => {
        const collector = new FfnStreamCollector(3);
        collector.push({ type: 'start', phase: 'queued' });
        collector.push({ type: 'progress', time: 1 });
        collector.push({ type: 'log', line: 'solver started' });
        const done = collector.push({ type: 'done', result: { success: true, logTail: 'ok', artifacts: [], findings: [] } });
        expect(done?.sequence).toBe(4);
        expect(collector.lastSequence).toBe(4);
        expect(collector.finished).toBe(true);
        expect(collector.result?.success).toBe(true);
        expect(collector.after(2).map((event) => event.sequence)).toEqual([3, 4]);
        collector.push({ type: 'log', line: 'after done' });
        expect(collector.after(0)).toHaveLength(3);
    });

    it('bounds retained events', () => {
        const collector = new FfnStreamCollector(2);
        for (let index = 0; index < MAX_STREAM_EVENTS + 5; index++) {
            collector.push({ type: 'progress', time: index });
        }
        expect(collector.after(0)).toHaveLength(2);
        expect(collector.lastSequence).toBe(MAX_STREAM_EVENTS + 5);
    });
});

describe('toFfnStreamStartResult / toFfnStreamEventsResult / toFfnCancelRunResult', () => {
    it('normalizes start, poll, and cancel payloads', () => {
        const start = toFfnStreamStartResult({ success: true, jobId: 'job-1', events: [{ type: 'start' }], findings: [] });
        expect(start).toMatchObject({ success: true, jobId: 'job-1' });
        expect(start.events[0].sequence).toBe(1);

        const poll = toFfnStreamEventsResult({
            success: true,
            jobId: 'job-1',
            status: 'done',
            events: [{ type: 'progress', sequence: 3, time: 2 }],
            nextSequence: 3,
            result: { success: true, keff: 1.0, logTail: '', artifacts: [], findings: [] },
            findings: []
        });
        expect(poll.status).toBe('done');
        expect(poll.result?.keff).toBe(1);
        expect(poll.events[0].sequence).toBe(3);

        const cancel = toFfnCancelRunResult({ success: true, jobId: 'job-1', found: true, cancelled: true, status: 'cancelled' });
        expect(cancel.cancelled).toBe(true);
    });

    it('falls back to unknown for malformed polls', () => {
        const poll = toFfnStreamEventsResult(undefined);
        expect(poll.status).toBe('unknown');
        expect(poll.events).toEqual([]);
        expect(poll.nextSequence).toBe(0);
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
                    reference: 'foamForNuclear guided reactor slab',
                    parameterSummary: 'Height and time controls',
                    parameters: [
                        { key: 'length', label: 'Slab height', kind: 'number', unit: 'm', defaultValue: 1.5, min: 0.01, max: 100 },
                        { key: 'mode', label: 'Mode', kind: 'select', options: [{ value: 'a', label: 'A' }] },
                        { key: 'bad', label: 'Bad', kind: 'other' }
                    ]
                },
                { id: 'bad', name: 'Bad', kind: 'other', description: '', buildable: false, solver: '' }
            ],
            findings: []
        });
        expect(result.templates).toHaveLength(1);
        expect(result.templates[0]).toMatchObject({
            id: 'slab-1d-1g',
            kind: 'guided',
            buildable: true,
            parameterSummary: 'Height and time controls'
        });
        expect(result.templates[0].parameters).toHaveLength(2);
        expect(result.templates[0].parameters?.[1].options).toEqual([{ value: 'a', label: 'A' }]);
    });
});

describe('toFfnOpenMcDomainsResult', () => {
    it('keeps cells, materials, and universes and drops malformed rows', () => {
        const result = toFfnOpenMcDomainsResult({
            success: true,
            source: '/workspace/openmc/model.xml',
            domains: [
                { domain: 'Fuel Pellet', domainType: 'cell', id: '1', zone: 'fuel', fuelFraction: 1, fissile: true, volume: 1.5 },
                { domain: 'Water', domainType: 'material', id: '2', zone: 'water', fuelFraction: 0 },
                { domain: '', domainType: 'cell' },
                { domain: 'Bad', domainType: 'surface' }
            ],
            findings: []
        });
        expect(result.success).toBe(true);
        expect(result.source).toBe('/workspace/openmc/model.xml');
        expect(result.domains).toHaveLength(2);
        expect(result.domains[0]).toMatchObject({ domain: 'Fuel Pellet', domainType: 'cell', fissile: true, volume: 1.5 });
    });
});

describe('getToolchainInstaller', () => {
    it('returns the shipped installer and selected interpreter without probing Python', async () => {
        const service = installerLookupService(async () => '/env/bin/python');
        await expect(service.getToolchainInstaller()).resolves.toEqual({
            scriptPath: '/repo/extensions/openfoam-studio/python/install_openfoam_toolchain.sh',
            pythonCommand: '/env/bin/python'
        });
    });

    it('keeps the installer path when the interpreter lookup fails', async () => {
        const service = installerLookupService(async () => {
            throw new Error('no environment');
        });
        await expect(service.getToolchainInstaller()).resolves.toEqual({
            scriptPath: '/repo/extensions/openfoam-studio/python/install_openfoam_toolchain.sh'
        });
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

        const domains = await service.discoverOpenMcDomains({ modelDirectory: '/tmp/workspace/openmc' });
        expect(domains.success).toBe(false);
        expect(domains.domains).toEqual([]);
        expect(domains.findings[0].code).toBe('openfoam.missing-service');

        const stream = await service.runCaseStream({ projectFile: '/tmp/workspace/guided.nuke-openfoam' });
        expect(stream.success).toBe(false);
        expect(stream.events).toEqual([]);
        expect(stream.findings[0].code).toBe('openfoam.missing-service');

        const unknown = await service.cancelRun('missing-job');
        expect(unknown.success).toBe(false);
        expect(unknown.found).toBe(false);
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

        const domains = await service.discoverOpenMcDomains({ modelDirectory: '/tmp/workspace/openmc' });
        expect(domains.findings[0].code).toBe('openfoam.missing-python');

        const stream = await service.runCaseStream({ projectFile: '/tmp/workspace/guided.nuke-openfoam' });
        expect(stream.findings[0].code).toBe('openfoam.missing-python');
    });

    it('reports an invalid source script before spawning', async () => {
        const service = resolvedScriptService();
        const missing = path.join(os.tmpdir(), `nuke-openfoam-missing-bashrc-${Date.now()}`, 'etc', 'bashrc');
        const environment = await service.checkEnvironment({ bashrc: missing });
        expect(environment.success).toBe(false);
        expect(environment.ready).toBe(false);
        expect(environment.missing).toEqual(['OpenFOAM source script']);
        expect(environment.findings[0]).toMatchObject({ severity: 'error', code: 'openfoam.invalid-bashrc' });
        expect(environment.error).toContain('does not exist');

        const solvers = await service.listSolvers({ bashrc: missing });
        expect(solvers.success).toBe(false);
        expect(solvers.findings[0].code).toBe('openfoam.invalid-bashrc');

        const tutorials = await service.listTutorials({ bashrc: missing });
        expect(tutorials.success).toBe(false);
        expect(tutorials.findings[0].code).toBe('openfoam.invalid-bashrc');

        const build = await service.buildCase({
            outputDirectory: '/tmp/workspace',
            projectName: 'guided',
            templateId: 'slab-1d-1g',
            parameters: {},
            bashrc: missing
        });
        expect(build.success).toBe(false);
        expect(build.findings[0].code).toBe('openfoam.invalid-bashrc');

        const run = await service.runCase({ projectFile: '/tmp/workspace/guided.nuke-openfoam', bashrc: missing });
        expect(run.success).toBe(false);
        expect(run.findings[0].code).toBe('openfoam.invalid-bashrc');

        const summary = await service.summarizeResults({ caseDirectory: '/tmp/workspace/guided', bashrc: missing });
        expect(summary.success).toBe(false);
        expect(summary.findings[0].code).toBe('openfoam.invalid-bashrc');

        const preview = await service.previewOpenMcNuclearData({ ...HANDOFF_REQUEST, bashrc: missing });
        expect(preview.success).toBe(false);
        expect(preview.findings[0].code).toBe('openfoam.invalid-bashrc');

        const applied = await service.applyOpenMcNuclearData({ ...HANDOFF_REQUEST, bashrc: missing });
        expect(applied.success).toBe(false);
        expect(applied.findings[0].code).toBe('openfoam.invalid-bashrc');

        const domains = await service.discoverOpenMcDomains({ modelDirectory: '/tmp/workspace/openmc', bashrc: missing });
        expect(domains.success).toBe(false);
        expect(domains.findings[0].code).toBe('openfoam.invalid-bashrc');

        const stream = await service.runCaseStream({ projectFile: '/tmp/workspace/guided.nuke-openfoam', bashrc: missing });
        expect(stream.success).toBe(false);
        expect(stream.findings[0].code).toBe('openfoam.invalid-bashrc');
    });
});

const scriptedDirs: string[] = [];

afterEach(() => {
    for (const directory of scriptedDirs.splice(0)) {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

class ScriptedStreamService extends OpenFOAMBackendServiceImpl {
    constructor(
        private readonly scriptPath: string,
        command: string
    ) {
        super();
        // Spawn validation requires a python-named interpreter; expose the
        // Node test binary through a `python` symlink so scripted bridges run.
        let resolvedCommand = command;
        if (!/^python(?:3(?:\.\d+)?)?(?:\.exe)?$/i.test(path.basename(command))) {
            try {
                const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-python-'));
                scriptedDirs.push(directory);
                const link = path.join(directory, 'python');
                fs.symlinkSync(command, link);
                resolvedCommand = link;
            } catch {
                resolvedCommand = command;
            }
        }
        (this as unknown as { nukeCoreService: { getPythonCommand: () => Promise<string> } }).nukeCoreService = {
            getPythonCommand: async () => resolvedCommand
        };
    }

    protected override resolveScript(): string | undefined {
        return this.scriptPath;
    }
}

function scriptedStreamService(): OpenFOAMBackendServiceImpl {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-stream-'));
    scriptedDirs.push(directory);
    const scriptPath = path.join(directory, 'stream.js');
    fs.writeFileSync(
        scriptPath,
        `const fs = require('fs');
const requestIndex = process.argv.indexOf('--request');
const request = JSON.parse(fs.readFileSync(process.argv[requestIndex + 1], 'utf8'));
const emit = (event) => process.stdout.write(JSON.stringify(event) + '\\n');
if (request.projectFile.includes('cancel')) {
    process.on('SIGTERM', () => {
        emit({ type: 'done', result: { success: true, logTail: 'late completion', artifacts: [], findings: [] } });
        process.exitCode = 0;
        clearInterval(timer);
    });
    emit({ type: 'start', phase: 'running' });
    const timer = setInterval(() => emit({ type: 'progress', time: 1 }), 25);
} else {
    emit({ type: 'start', phase: 'running' });
    if (request.projectFile.includes('backlog')) {
        for (let time = 1; time <= 600; time++) emit({ type: 'progress', time });
    }
    setTimeout(() => {
        emit({ type: 'progress', time: 1, keff: 1.01, residual: { label: 'flux0', value: 1e-5 } });
        emit({ type: 'done', result: { success: true, keff: 1.01, logTail: 'done', artifacts: [], findings: [] } });
    }, 30);
}
`,
        'utf-8'
    );
    return new ScriptedStreamService(scriptPath, process.execPath);
}

async function pollStream(
    service: OpenFOAMBackendServiceImpl,
    jobId: string,
    predicate: (status: string, events: import('../common/openfoam-studio-protocol').FfnRunEvent[]) => boolean,
    timeoutMs = 5000
): Promise<{
    events: import('../common/openfoam-studio-protocol').FfnRunEvent[];
    status: string;
    result?: import('../common/openfoam-studio-protocol').RunFfnCaseResult;
}> {
    const events: import('../common/openfoam-studio-protocol').FfnRunEvent[] = [];
    let cursor = 0;
    const deadline = Date.now() + timeoutMs;
    let status = 'running';
    let result: import('../common/openfoam-studio-protocol').RunFfnCaseResult | undefined;
    while (Date.now() < deadline) {
        const poll = await service.runCaseStreamEvents!({ jobId, after: cursor });
        expect(poll.success).toBe(true);
        events.push(...poll.events);
        cursor = poll.nextSequence;
        status = poll.status;
        result = poll.result ?? result;
        if (predicate(status, events)) {
            return { events, status, ...(result === undefined ? {} : { result }) };
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`Stream job did not reach the expected state; last status ${status}.`);
}

describe('streaming jobs', () => {
    it('streams start/progress/done events from a child process', async () => {
        const service = scriptedStreamService();
        try {
            const started = await service.runCaseStream({ projectFile: '/tmp/done.nuke-openfoam' });
            expect(started.success).toBe(true);
            expect(started.jobId).toBeDefined();
            const polled = await pollStream(service, started.jobId!, (status) => status === 'done');
            expect(polled.events[0].type).toBe('start');
            expect(polled.events.some((event) => event.type === 'progress' && event.keff === 1.01)).toBe(true);
            expect(polled.events[polled.events.length - 1].type).toBe('done');
            expect(polled.result?.keff).toBe(1.01);
            expect(polled.result?.success).toBe(true);
        } finally {
            service.onStop();
        }
    });

    it('cancels a running job and emits a terminal error event', async () => {
        const service = scriptedStreamService();
        try {
            const started = await service.runCaseStream({ projectFile: '/tmp/cancel.nuke-openfoam' });
            expect(started.success).toBe(true);
            await pollStream(service, started.jobId!, (status, events) => status === 'running' && events.length > 0);
            const cancelled = await service.cancelRun(started.jobId!);
            expect(cancelled).toMatchObject({ success: true, found: true, cancelled: true, status: 'cancelled' });
            const polled = await pollStream(
                service,
                started.jobId!,
                (status, events) => status === 'cancelled' && events.some((event) => event.type === 'error')
            );
            const terminal = polled.events[polled.events.length - 1];
            expect(terminal.type).toBe('error');
            expect(terminal.message).toContain('cancelled');
            expect(polled.result?.success).toBe(false);
            expect(polled.events.some((event) => event.type === 'done')).toBe(false);
        } finally {
            service.onStop();
        }
    });

    it('finds the already running saved stream by project and prevents a duplicate', async () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-cancel-'));
        scriptedDirs.push(directory);
        const project = path.join(directory, 'channel.nuke-openfoam');
        const other = path.join(directory, 'other.nuke-openfoam');
        const contents = JSON.stringify({ state: createDefaultOpenFOAMState() });
        fs.writeFileSync(project, contents);
        fs.writeFileSync(other, contents);
        const service = scriptedStreamService();
        try {
            const started = await service.runCaseStream({ projectFile: project, saveRun: true });
            await pollStream(service, started.jobId!, (status, events) => status === 'running' && events.length > 0);
            const { activeStream, runs } = await service.listSavedRuns(project);
            expect(activeStream).toMatchObject({ jobId: started.jobId, runId: runs[0].id });
            expect((await service.listSavedRuns(other)).activeStream).toBeUndefined();
            const duplicate = await service.runCaseStream({ projectFile: project, saveRun: true });
            expect(duplicate.findings[0]?.code).toBe('openfoam.active-stream');
            expect((await service.listSavedRuns(project)).runs).toHaveLength(1);
            const replay = await service.runCaseStreamEvents({ jobId: activeStream!.jobId });
            expect(replay.events[0]?.type).toBe('start');
            await service.cancelRun(started.jobId!);
            await pollStream(service, started.jobId!, (status) => status === 'cancelled');
            expect((await service.listSavedRuns(project)).activeStream).toBeUndefined();
        } finally {
            service.onStop();
        }
    });

    it('retains later pages when the solver finishes with an event backlog', async () => {
        const service = scriptedStreamService();
        try {
            const started = await service.runCaseStream({ projectFile: '/tmp/backlog.nuke-openfoam' });
            await pollStream(service, started.jobId!, (status) => status === 'done');
            const first = await service.runCaseStreamEvents({ jobId: started.jobId!, after: 0 });
            expect(first.hasMore).toBe(true);
            expect(first.events.some((event) => event.type === 'done')).toBe(false);
            const last = await service.runCaseStreamEvents({ jobId: started.jobId!, after: first.nextSequence });
            expect(last.hasMore).toBeUndefined();
            expect(last.events.at(-1)?.type).toBe('done');
        } finally {
            service.onStop();
        }
    });

    it('reports unknown job ids for polling and cancel', async () => {
        const service = new OpenFOAMBackendServiceImpl();
        const poll = await service.runCaseStreamEvents({ jobId: 'missing' });
        expect(poll.success).toBe(false);
        expect(poll.status).toBe('unknown');
        const cancel = await service.cancelRun({ jobId: 'missing' });
        expect(cancel.success).toBe(false);
        expect(cancel.found).toBe(false);
    });
});

describe('attempt runtime provenance', () => {
    function guidedProject(root: string): string {
        const project = path.join(root, 'guided.nuke-openfoam');
        fs.writeFileSync(project, JSON.stringify({ version: '0.1.0', state: createDefaultOpenFOAMState() }, undefined, 2));
        return project;
    }

    function runtimeScript(root: string): string {
        const script = path.join(root, 'runtime-run.cjs');
        fs.writeFileSync(
            script,
            `const fs = require('fs');
const request = JSON.parse(fs.readFileSync(process.argv[process.argv.indexOf('--request') + 1], 'utf8'));
if (!request.projectFile.includes('.runs')) process.exit(2);
console.log(JSON.stringify({
    success: true,
    logTail: 'Time = 1',
    artifacts: [],
    findings: [],
    runtimeObservation: {
        version: 1,
        source: 'bridge',
        capturedAt: '2026-12-09T10:00:05.000Z',
        solverDistribution: { status: 'observed', value: 'esi' },
        solverVersion: { status: 'observed', value: 'v2606' },
        pythonBridge: {
            pythonVersion: { status: 'observed', value: '3.13.5' },
            ffnVersion: { status: 'observed', value: 'v2512' }
        }
    }
}));`
        );
        return script;
    }

    it('freezes launch fields and records bridge observations from a local run', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-runtime-'));
        scriptedDirs.push(root);
        const project = guidedProject(root);
        const service = new ScriptedStreamService(runtimeScript(root), process.execPath);
        try {
            const result = await service.runCase({ projectFile: project, saveRun: true });
            expect(result.success).toBe(true);
            const { runs } = await service.listSavedRuns(project);
            expect(runs).toHaveLength(1);
            expect(runs[0].runtime).toMatchObject({
                version: 1,
                launch: { solver: 'GeN-Foam', executionMode: 'local', processes: 1, toolchain: { state: 'ambient' } },
                observations: {
                    version: 1,
                    source: 'bridge',
                    capturedAt: '2026-12-09T10:00:05.000Z',
                    solverDistribution: { status: 'observed', value: 'esi' },
                    solverVersion: { status: 'observed', value: 'v2606' },
                    pythonBridge: {
                        pythonVersion: { status: 'observed', value: '3.13.5' },
                        ffnVersion: { status: 'observed', value: 'v2512' }
                    }
                }
            });
            const inputs = await service.readRunEngineeringInputs({ projectFile: project, runId: runs[0].id });
            expect(inputs.runtime).toEqual(runs[0].runtime);
        } finally {
            service.onStop();
        }
    });

    it('fails a pinned launch when the source script fails instead of using ambient OpenFOAM', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-source-failure-'));
        scriptedDirs.push(root);
        const project = guidedProject(root);
        const bashrc = path.join(root, 'etc', 'bashrc');
        fs.mkdirSync(path.dirname(bashrc), { recursive: true });
        fs.writeFileSync(bashrc, 'false\n');
        const service = new ScriptedStreamService(runtimeScript(root), process.execPath);
        const previous = process.env.WM_PROJECT_VERSION;
        process.env.WM_PROJECT_VERSION = 'v2606';
        try {
            const result = await service.runCase({ projectFile: project, saveRun: true, bashrc });
            expect(result.success).toBe(false);
            expect(result.findings[0]).toMatchObject({ severity: 'error', code: 'openfoam.source-script-failed' });
            const { runs } = await service.listSavedRuns(project);
            expect(runs[0]).toMatchObject({ status: 'failed' });
            expect(runs[0].runtime?.launch).toMatchObject({
                solver: 'GeN-Foam',
                executionMode: 'local',
                processes: 1,
                toolchain: { state: 'applied', provenance: 'request' }
            });
            expect(runs[0].runtime?.observations).toMatchObject({
                source: 'bridge',
                solverDistribution: { status: 'unavailable', reason: 'launch-failed' },
                solverVersion: { status: 'unavailable', reason: 'launch-failed' },
                pythonBridge: {
                    pythonVersion: { status: 'unavailable', reason: 'launch-failed' },
                    ffnVersion: { status: 'unavailable', reason: 'launch-failed' }
                }
            });
        } finally {
            if (previous === undefined) {
                delete process.env.WM_PROJECT_VERSION;
            } else {
                process.env.WM_PROJECT_VERSION = previous;
            }
            service.onStop();
        }
    });

    it('fails a streamed pinned launch when the source script fails', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-source-stream-'));
        scriptedDirs.push(root);
        const project = guidedProject(root);
        const bashrc = path.join(root, 'etc', 'bashrc');
        fs.mkdirSync(path.dirname(bashrc), { recursive: true });
        fs.writeFileSync(bashrc, 'false\n');
        const service = new ScriptedStreamService(runtimeScript(root), process.execPath);
        try {
            const started = await service.runCaseStream({ projectFile: project, saveRun: true, bashrc });
            expect(started.success).toBe(true);
            const polled = await pollStream(service, started.jobId!, (status) => status === 'error');
            const terminal = polled.events.at(-1);
            expect(terminal?.type).toBe('error');
            expect(terminal?.result?.findings[0]).toMatchObject({ code: 'openfoam.source-script-failed' });
            const { runs } = await service.listSavedRuns(project);
            expect(runs[0].runtime?.observations?.solverVersion).toEqual({ status: 'unavailable', reason: 'launch-failed' });
        } finally {
            service.onStop();
        }
    });
    it('records a custom solver and its frozen process count', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-runtime-custom-'));
        scriptedDirs.push(root);
        const project = path.join(root, 'channel.nuke-openfoam');
        fs.writeFileSync(
            project,
            JSON.stringify(
                {
                    version: '0.1.0',
                    state: {
                        kind: 'custom',
                        solver: 'buoyantPimpleFoam',
                        processes: 3,
                        metadata: { name: 'channel' },
                        artifacts: {}
                    }
                },
                undefined,
                2
            )
        );
        const service = new ScriptedStreamService(runtimeScript(root), process.execPath);
        try {
            const result = await service.runCase({ projectFile: project, saveRun: true });
            expect(result.success).toBe(true);
            const [run] = (await service.listSavedRuns(project)).runs;
            expect(run.runtime?.launch).toMatchObject({
                solver: 'buoyantPimpleFoam',
                executionMode: 'local',
                processes: 3,
                toolchain: { state: 'ambient' }
            });
        } finally {
            service.onStop();
        }
    });

    it('uses an explicit resolver selection when supplied', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-runtime-selection-'));
        scriptedDirs.push(root);
        const project = guidedProject(root);
        const service = new ScriptedStreamService(runtimeScript(root), process.execPath);
        try {
            const result = await service.runCase({
                projectFile: project,
                saveRun: true,
                runtimeToolchain: { state: 'applied', provenance: 'setting', toolchainId: 'openfoam-exported' }
            });
            expect(result.success).toBe(true);
            const [run] = (await service.listSavedRuns(project)).runs;
            expect(run.runtime?.launch.toolchain).toEqual({
                state: 'applied',
                provenance: 'setting',
                toolchainId: 'openfoam-exported'
            });
        } finally {
            service.onStop();
        }
    });

    it('records the applied project toolchain and its selection provenance', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-runtime-toolchain-'));
        scriptedDirs.push(root);
        const tree = path.join(root, 'OpenFOAM-v2606');
        const etc = path.join(tree, 'etc');
        fs.mkdirSync(etc, { recursive: true });
        const bashrc = path.join(etc, 'bashrc');
        fs.writeFileSync(bashrc, 'export WM_PROJECT_VERSION=v2606\n');
        const previous = process.env.NUKE_OPENFOAM_TOOLCHAIN_ROOT;
        process.env.NUKE_OPENFOAM_TOOLCHAIN_ROOT = path.join(root, 'toolchains');
        const service = new ScriptedStreamService(runtimeScript(root), process.execPath);
        try {
            const registered = await service.registerToolchain({ bashrc });
            expect(registered.success).toBe(true);
            const toolchainId = registered.toolchain?.descriptor.id;
            expect(toolchainId).toBeDefined();
            const state = { ...createDefaultOpenFOAMState(), toolchainId };
            const project = path.join(root, 'guided.nuke-openfoam');
            fs.writeFileSync(project, JSON.stringify({ version: '0.1.0', state }, undefined, 2));

            const result = await service.runCase({ projectFile: project, saveRun: true, bashrc });
            expect(result.success).toBe(true);
            const [run] = (await service.listSavedRuns(project)).runs;
            expect(run.runtime?.launch.toolchain).toEqual({
                state: 'applied',
                provenance: 'project',
                toolchainId
            });
        } finally {
            if (previous === undefined) {
                delete process.env.NUKE_OPENFOAM_TOOLCHAIN_ROOT;
            } else {
                process.env.NUKE_OPENFOAM_TOOLCHAIN_ROOT = previous;
            }
            service.onStop();
        }
    });
});

describe('saved solver runs', () => {
    it('inventories a fresh remote attempt before any fields have been downloaded', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-checkpoints-'));
        scriptedDirs.push(root);
        const projectFile = path.join(root, 'remote.nuke-openfoam');
        fs.writeFileSync(projectFile, JSON.stringify({ state: { kind: 'custom', solver: 'icoFoam' } }));
        const attempt = prepareSavedRun(projectFile, undefined, { host: 'cluster-a', mode: 'ssh' });
        finishSavedRun(attempt, { success: true, logTail: '', artifacts: [], findings: [] });
        const [run] = listSavedRuns(projectFile, toFfnRunResult).runs;
        expect(run.caseDirectory).toBeUndefined();
        const script = path.join(root, 'checkpoint.cjs');
        fs.writeFileSync(
            script,
            `const fs = require('node:fs');
const path = require('node:path');
const request = JSON.parse(fs.readFileSync(process.argv[process.argv.indexOf('--request') + 1], 'utf8'));
if (request.operation !== 'listRemoteCheckpoints' || path.dirname(request.projectFile) !== process.cwd()) {
    process.exit(1);
}
console.log(JSON.stringify({ success: true, times: [], findings: [] }));`
        );
        const service = new ScriptedStreamService(script, process.execPath);
        expect(await service.listRemoteCheckpoints({ projectFile, runId: run.id })).toEqual({
            success: true,
            times: [],
            findings: []
        });
    });

    it('reconnects a remote attempt only on its original target and exposes downloaded checkpoints', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-remote-'));
        scriptedDirs.push(root);
        const project = path.join(root, 'remote.nuke-openfoam');
        fs.writeFileSync(project, JSON.stringify({ state: { kind: 'custom', solver: 'chtMultiRegionFoam' } }));
        const target = { host: 'cluster-a', mode: 'slurm' } as const;
        const attempt = prepareSavedRun(project, undefined, target);
        const id = path.basename(attempt.directory);
        const directory = path.join(attempt.directory, 'case');
        fs.mkdirSync(directory);
        expect(readRemoteAttempt(project, id, target).directory).toBe(attempt.directory);
        expect(() => readRemoteAttempt(project, id, { ...target, host: 'cluster-b' })).toThrow('SSH host and mode');
        expect(() => readRemoteAttempt(project, '../case', target)).toThrow('Select a saved remote attempt.');
        const stopped = { success: false, logTail: 'cancelled', artifacts: [], findings: [] };
        finishSavedRun(attempt, stopped, true);
        const [before] = listSavedRuns(project, toFfnRunResult).runs;
        expect(before).toMatchObject({ id, status: 'cancelled', remote: target, solver: 'chtMultiRegionFoam' });
        expect(before.caseDirectory).toBeUndefined();
        finishSavedRun(readRemoteAttempt(project, id, target), stopped, true, true);
        const [after] = listSavedRuns(project, toFfnRunResult).runs;
        expect(after).toMatchObject({ caseDirectory: directory, status: 'cancelled', finishedAt: before.finishedAt });
    });

    it('stages the selected checkpoint from every rank of a stopped parallel case', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-parallel-restart-'));
        scriptedDirs.push(root);
        const project = path.join(root, 'transport.nuke-openfoam');
        fs.writeFileSync(project, JSON.stringify({ state: { kind: 'custom', solver: 'buoyantPimpleFoam', processes: 2 } }));
        const original = prepareSavedRun(project);
        const source = path.join(original.directory, 'case');
        for (const folder of [
            '0',
            'constant',
            'system',
            'processor0/constant',
            'processor1/constant',
            'processor0/0.2',
            'processor1/0.2'
        ]) {
            fs.mkdirSync(path.join(source, folder), { recursive: true });
        }
        for (const rank of [0, 1]) {
            fs.writeFileSync(path.join(source, `processor${rank}/0.2/T`), String(rank));
        }
        finishSavedRun(original, { success: false, logTail: '', artifacts: [], findings: [] }, true);
        const [saved] = listSavedRuns(project, toFfnRunResult).runs;
        const resumed = prepareRestartRun(project, { runId: saved.id, timeId: '0.2', endTime: 1 }, saved);
        for (const rank of [0, 1]) {
            expect(fs.readFileSync(path.join(resumed.directory, `case/processor${rank}/0.2/T`), 'utf8')).toBe(String(rank));
        }
        expect(fs.existsSync(path.join(source, '0.2'))).toBe(false);
    });
    it('continues one written time from the original snapshot in a separate attempt', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-restart-'));
        scriptedDirs.push(root);
        const projectFile = path.join(root, 'channel.nuke-openfoam');
        fs.writeFileSync(projectFile, JSON.stringify({ state: { kind: 'custom', solver: 'buoyantPimpleFoam', endTime: 1 } }));
        const original = prepareSavedRun(projectFile);
        const caseDirectory = path.join(original.directory, 'case');
        for (const folder of ['0', 'constant', 'system', '0.5', '1']) {
            fs.mkdirSync(path.join(caseDirectory, folder), { recursive: true });
        }
        fs.writeFileSync(path.join(caseDirectory, '0.5/T'), 'original field');
        finishSavedRun(original, { success: true, logTail: '', artifacts: [], findings: [] });
        fs.writeFileSync(projectFile, JSON.stringify({ state: { kind: 'custom', solver: 'icoFoam', endTime: 3 } }));
        const [source] = listSavedRuns(projectFile, toFfnRunResult).runs;
        const point = { runId: source.id, timeId: '0.5', endTime: 2 };
        const resumed = prepareRestartRun(projectFile, point, source);
        expect(resumed.record.restart).toEqual(point);
        expect(resumed.logName).toBe('log.buoyantPimpleFoam');
        expect(JSON.parse(fs.readFileSync(resumed.snapshotFile, 'utf8')).state).toMatchObject({ solver: 'buoyantPimpleFoam', endTime: 2 });
        const copied = path.join(resumed.directory, 'case/0.5/T');
        expect(fs.readFileSync(copied, 'utf8')).toBe('original field');
        fs.writeFileSync(copied, 'continued field');
        expect(fs.readFileSync(path.join(caseDirectory, '0.5/T'), 'utf8')).toBe('original field');
        expect(fs.existsSync(path.join(resumed.directory, 'case/1'))).toBe(false);
        expect(() => prepareRestartRun(projectFile, point, { ...source, status: 'running' })).toThrow('stopped custom run');
        expect(prepareRestartRun(projectFile, point, { ...source, status: 'cancelled' }).record.restart).toEqual(point);
        expect(() => prepareRestartRun(projectFile, { ...point, endTime: 0.5 }, source)).toThrow('later end time');
        fs.symlinkSync(projectFile, path.join(caseDirectory, '0.5/external'));
        expect(() => prepareRestartRun(projectFile, point, source)).toThrow('regular case files');
    });
    it('renames a saved attempt through the backend without touching its snapshot', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-display-'));
        scriptedDirs.push(root);
        const project = path.join(root, 'fftf.nuke-openfoam');
        fs.writeFileSync(project, JSON.stringify({ state: createDefaultOpenFOAMState('2d-fftf') }));
        const attempt = prepareSavedRun(project);
        finishSavedRun(attempt, { success: true, logTail: '', artifacts: [], findings: [] });
        const snapshot = fs.readFileSync(attempt.snapshotFile);
        const service = new OpenFOAMBackendServiceImpl();
        const runId = path.basename(attempt.directory);

        expect(await service.updateRunDisplay({ projectFile: project, runId, name: '  Baseline  ' })).toEqual({
            success: true,
            findings: [],
            displayName: 'Baseline'
        });
        expect(fs.readFileSync(attempt.snapshotFile)).toEqual(snapshot);
        expect((await service.listSavedRuns(project)).runs[0].displayName).toBe('Baseline');

        const invalid = await service.updateRunDisplay({ projectFile: project, runId: '../case', name: 'Outside' });
        expect(invalid.success).toBe(false);
        expect(invalid.findings[0].code).toBe('openfoam.run-display-update-failed');
    });

    it('isolates attempts and resolves their artifacts after moving the project', () => {
        const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-history-'));
        scriptedDirs.push(parent);
        const original = path.join(parent, 'original');
        fs.mkdirSync(original);
        const project = path.join(original, 'fftf.nuke-openfoam');
        const state = { templateId: '2d-fftf', solver: 'GeN-Foam', run: { processes: 1 }, artifacts: { caseDirectory: '/old/case' } };
        fs.writeFileSync(project, JSON.stringify({ state }));
        const first = prepareSavedRun(project);
        const second = prepareSavedRun(project, 2);
        expect(first.directory).not.toBe(second.directory);
        expect(JSON.parse(fs.readFileSync(first.snapshotFile, 'utf8')).state).toMatchObject({
            run: { processes: 1 },
            artifacts: { caseDirectory: 'case' }
        });
        expect(JSON.parse(fs.readFileSync(second.snapshotFile, 'utf8')).state.run.processes).toBe(2);
        for (const run of [first, second]) {
            fs.mkdirSync(path.join(run.directory, 'case'));
            const logFile = path.join(run.directory, 'case', 'log.GeN-Foam');
            fs.writeFileSync(logFile, run.directory);
            const cancelled = run === second;
            finishSavedRun(run, { success: !cancelled, logFile, logTail: '', artifacts: [project, logFile], findings: [] }, cancelled);
        }
        const saveAs = path.join(original, 'copy.nuke-openfoam');
        fs.copyFileSync(project, saveAs);
        expect(listSavedRuns(saveAs, toFfnRunResult).runs).toEqual([]);
        const moved = path.join(parent, 'moved');
        fs.renameSync(original, moved);
        const result = listSavedRuns(path.join(moved, path.basename(project)), toFfnRunResult);
        expect(result.findings).toEqual([]);
        expect(result.runs.map((run) => run.status).sort()).toEqual(['cancelled', 'succeeded']);
        for (const run of result.runs) {
            expect(run.result?.artifacts).toEqual([path.join(run.caseDirectory!, 'log.GeN-Foam')]);
            expect(run.result?.logFile?.startsWith(moved)).toBe(true);
        }
    });
});

describe('saved fields', () => {
    it('only opens a field artifact owned by the selected completed run', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-field-'));
        scriptedDirs.push(root);
        const projectFile = path.join(root, 'fftf.nuke-openfoam');
        const script = path.join(root, 'field.js');
        const outside = path.join(root, 'outside.vtk');
        fs.writeFileSync(projectFile, JSON.stringify({ state: createDefaultOpenFOAMState('2d-fftf') }));
        fs.writeFileSync(outside, 'external');
        fs.writeFileSync(script, `console.log(JSON.stringify({ success: true, artifact: ${JSON.stringify(outside)}, findings: [] }));`);
        const service = new ScriptedStreamService(script, process.execPath);
        const attempt = prepareSavedRun(projectFile);
        fs.mkdirSync(path.join(attempt.directory, 'case'));
        const request = { projectFile, runId: path.basename(attempt.directory), region: 'fluidRegion', timeId: '1', name: 'T' };
        expect(await service.exportRunField(request)).toMatchObject({ success: false });
        finishSavedRun(attempt, { success: true, logTail: '', artifacts: [], findings: [] });
        const result = await service.exportRunField(request);
        expect(result.success).toBe(false);
        expect(result.findings[0].message).toContain('outside the saved run');
        const frameRequest = {
            projectFile,
            runId: path.basename(attempt.directory),
            regions: ['fluidRegion'],
            timeId: '1',
            name: 'T',
            components: 1 as const,
            dimensions: [0, 0, 0, 1, 0, 0, 0]
        };
        expect(await service.exportRunFrame(frameRequest)).toMatchObject({ success: false });
        const frames = path.join(attempt.directory, 'frames');
        fs.mkdirSync(frames);
        const target = path.join(frames, 'frame.vtk');
        const report = `console.log(JSON.stringify({ success: true, artifact: ${JSON.stringify(target)}, findings: [] }));`;
        fs.writeFileSync(script, report);
        fs.symlinkSync(outside, target);
        expect(await service.exportRunFrame(frameRequest)).toMatchObject({ success: false });
        fs.unlinkSync(target);
        fs.writeFileSync(target, 'owned');
        expect(await service.exportRunFrame(frameRequest)).toMatchObject({ success: true, artifact: target });
    });
    it('normalizes one derived artifact inside the attempt-owned cache', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-derived-'));
        scriptedDirs.push(root);
        const projectFile = path.join(root, 'channel.nuke-openfoam');
        const script = path.join(root, 'derived.js');
        fs.writeFileSync(projectFile, JSON.stringify({ state: createDefaultOpenFOAMState('2d-fftf') }));
        const service = new ScriptedStreamService(script, process.execPath);
        const attempt = prepareSavedRun(projectFile);
        fs.mkdirSync(path.join(attempt.directory, 'case'));
        finishSavedRun(attempt, { success: true, logTail: '', artifacts: [], findings: [] });
        const derived = path.join(attempt.directory, 'derived');
        fs.mkdirSync(derived);
        const target = path.join(derived, 'derived-0123456789abcdef01234567-0123456789ab.vtp');
        fs.writeFileSync(target, '<?xml version="1.0"?>\n<VTKFile type="PolyData" version="0.1"></VTKFile>\n');
        const request = {
            projectFile,
            runId: path.basename(attempt.directory),
            kind: 'velocity-streamlines' as const,
            region: 'fluidRegion',
            timeId: '1',
            source: {
                name: 'U',
                association: 'cell' as const,
                components: 3 as const,
                dimensions: [0, 1, -1, 0, 0, 0, 0],
                unit: 'm/s'
            },
            seedPatch: 'inlet',
            seedCount: 4
        };
        const payload = {
            success: true,
            kind: 'velocity-streamlines',
            algorithmVersion: '1',
            artifact: target,
            arrays: ['speed'],
            units: { field: 'm/s', derived: 'm/s' },
            sourceFingerprint: '0123456789abcdef01234567',
            cacheKey: '0123456789abcdef01234567-0123456789ab',
            pointCount: 10,
            cellCount: 2,
            bounds: [0, 1, 0, 1, 0, 1],
            maxSpeed: 1.2,
            speedRange: [0.2, 1.2],
            seeds: {
                requested: 4,
                accepted: 4,
                completed: 4,
                skipped: 0,
                patch: 'inlet',
                density: 10,
                positions: [[0, 0, 0]]
            },
            integration: {
                method: 'rk2-midpoint',
                sampling: 'containing-cell',
                stepLength: 0.1,
                maxSteps: 10,
                maxLength: 1,
                pointBudget: 50
            },
            terminations: { 'mesh-exit': 4 },
            truncated: false,
            findings: []
        };
        fs.writeFileSync(script, `console.log(${JSON.stringify(JSON.stringify(payload))});`);
        const result = await service.exportRunDerivedView(request);
        expect(result).toMatchObject({
            success: true,
            kind: 'velocity-streamlines',
            artifact: target,
            artifactBytes: fs.statSync(target).size,
            seeds: { requested: 4, accepted: 4, completed: 4, patch: 'inlet' },
            integration: { method: 'rk2-midpoint', maxSteps: 10 }
        });
        expect(await service.exportRunDerivedView({ ...request, seedCount: 65 })).toMatchObject({ success: false });
        const outside = path.join(root, 'outside.vtp');
        fs.writeFileSync(outside, '<?xml version="1.0"?>\n<VTKFile type="PolyData"></VTKFile>\n');
        fs.writeFileSync(script, `console.log(${JSON.stringify(JSON.stringify({ ...payload, artifact: outside }))});`);
        expect(await service.exportRunDerivedView(request)).toMatchObject({ success: false });
        fs.writeFileSync(target, 'not a vtp');
        fs.writeFileSync(script, `console.log(${JSON.stringify(JSON.stringify(payload))});`);
        expect(await service.exportRunDerivedView(request)).toMatchObject({ success: false });
        fs.writeFileSync(target, '<?xml version="1.0"?>\n<VTKFile type="PolyData" version="0.1"></VTKFile>\n');
        fs.writeFileSync(script, `console.log(${JSON.stringify(JSON.stringify({ ...payload, pointCount: 250_001 }))});`);
        expect(await service.exportRunDerivedView(request)).toMatchObject({ success: false });
    });

    it('returns a field range probe without an artifact', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-derived-range-'));
        scriptedDirs.push(root);
        const projectFile = path.join(root, 'channel.nuke-openfoam');
        const script = path.join(root, 'range.js');
        fs.writeFileSync(projectFile, JSON.stringify({ state: createDefaultOpenFOAMState('2d-fftf') }));
        const service = new ScriptedStreamService(script, process.execPath);
        const attempt = prepareSavedRun(projectFile);
        fs.mkdirSync(path.join(attempt.directory, 'case'));
        finishSavedRun(attempt, { success: true, logTail: '', artifacts: [], findings: [] });
        fs.writeFileSync(
            script,
            `console.log(${JSON.stringify(
                JSON.stringify({
                    success: true,
                    kind: 'temperature-isosurface',
                    algorithmVersion: '1',
                    arrays: ['T'],
                    units: { field: 'K', derived: 'K' },
                    sourceFingerprint: '0123456789abcdef01234567',
                    cacheKey: '0123456789abcdef01234567-0123456789ab',
                    fieldRange: [300, 302],
                    bounds: [0, 1, 0, 1, 0, 1],
                    findings: []
                })
            )});`
        );
        const result = await service.exportRunDerivedView({
            projectFile,
            runId: path.basename(attempt.directory),
            kind: 'temperature-isosurface',
            region: 'fluidRegion',
            timeId: '1',
            source: {
                name: 'T',
                association: 'cell',
                components: 1,
                dimensions: [0, 0, 0, 1, 0, 0, 0],
                unit: 'K'
            }
        });
        expect(result).toMatchObject({ success: true, fieldRange: [300, 302], format: 'vtp' });
        expect(result.artifact).toBeUndefined();
    });
});

describe('saved line and patch measurements', () => {
    it('keeps finite cut-plane measurements and drops malformed fields', () => {
        expect(
            toFfnSampleMeasurements({
                area: 0.01,
                areaWeightedMean: 350,
                componentMeans: [0.2, 0, 0],
                volumetricFlow: 0.002,
                flowMethod: 'cell-velocity',
                fieldName: 'T',
                unit: 'K',
                normal: [1, 0, 0],
                signConvention: 'Positive flow follows the normal.'
            })
        ).toEqual({
            area: 0.01,
            areaWeightedMean: 350,
            componentMeans: [0.2, 0, 0],
            volumetricFlow: 0.002,
            flowMethod: 'cell-velocity',
            fieldName: 'T',
            unit: 'K',
            normal: [1, 0, 0],
            signConvention: 'Positive flow follows the normal.'
        });
        expect(toFfnSampleMeasurements({ area: Infinity, normal: [1, 0], flowMethod: 'unknown' })).toBeUndefined();
    });

    function savedRun(
        root: string,
        name: string,
        output: string
    ): { projectFile: string; runId: string; service: OpenFOAMBackendServiceImpl } {
        const projectFile = path.join(root, `${name}.nuke-openfoam`);
        fs.writeFileSync(projectFile, JSON.stringify({ state: createDefaultOpenFOAMState('2d-fftf') }));
        const script = path.join(root, `${name}.js`);
        fs.writeFileSync(script, output);
        const service = new ScriptedStreamService(script, process.execPath);
        const attempt = prepareSavedRun(projectFile);
        fs.mkdirSync(path.join(attempt.directory, 'case'));
        finishSavedRun(attempt, { success: true, logTail: '', artifacts: [], findings: [] });
        return { projectFile, runId: path.basename(attempt.directory), service };
    }

    it('dispatches a line profile and validates its endpoints and stations', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-line-'));
        scriptedDirs.push(root);
        const { projectFile, runId, service } = savedRun(
            root,
            'line',
            `const fs = require('fs');
const path = require('path');
const index = process.argv.indexOf('--request');
const request = JSON.parse(fs.readFileSync(process.argv[index + 1], 'utf8'));
const directory = path.join(path.dirname(request.caseDirectory), 'samples');
fs.mkdirSync(directory, { recursive: true });
const csv = path.join(directory, 'sample-0123456789abcdef01234567.csv');
fs.writeFileSync(csv, 'distance_m,x_m,y_m,z_m,status,T\\n');
console.log(JSON.stringify({ success: true, findings: [], timeUnit: 's', timeId: request.timeId, time: 1, unit: request.operation + ':' + request.stations, rows: [
    { distance: 0, position: [0, 0, 0], status: 'sampled', values: [300] },
    { distance: 1, position: [1, 0, 0], status: 'outside-region' },
    { distance: 2, position: [2, 0, 0], status: 'sampled' }
], csv }));`
        );
        const request = {
            projectFile,
            runId,
            region: 'default',
            timeId: '1',
            name: 'T',
            components: 1 as const,
            dimensions: [0, 0, 0, 1, 0, 0, 0],
            start: [0, 0, 0] as [number, number, number],
            end: [1, 0, 0] as [number, number, number],
            stations: 3
        };
        const result = await service.profileRun(request);
        expect(result).toMatchObject({ success: true, timeUnit: 's', timeId: '1', time: 1, unit: 'profileRun:3' });
        expect(result.rows).toHaveLength(3);
        expect(result.rows[0]).toEqual({ distance: 0, position: [0, 0, 0], status: 'sampled', values: [300] });
        expect(result.rows[1]).toEqual({ distance: 1, position: [1, 0, 0], status: 'outside-region' });
        expect(result.rows[2]).toMatchObject({ status: 'unavailable-field' });
        expect(result.csv && path.basename(result.csv)).toBe('sample-0123456789abcdef01234567.csv');

        for (const invalid of [
            { ...request, stations: 1 },
            { ...request, stations: 501 },
            { ...request, end: [0, 0, 0] as [number, number, number] },
            { ...request, end: [Infinity, 0, 0] as [number, number, number] },
            { ...request, start: [1e10, 0, 0] as [number, number, number] },
            { ...request, components: 2 as unknown as 1 }
        ]) {
            const failed = await service.profileRun(invalid);
            expect(failed.success).toBe(false);
            expect(failed.findings[0].code).toBe('openfoam.sampling-failed');
        }
    });

    it('rejects a line CSV outside the attempt samples directory', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-line-'));
        scriptedDirs.push(root);
        const outside = path.join(root, 'sample-0123456789abcdef01234567.csv');
        fs.writeFileSync(outside, 'outside');
        const { projectFile, runId, service } = savedRun(
            root,
            'outside',
            `console.log(JSON.stringify({ success: true, findings: [], timeUnit: 's', timeId: '1', time: 1, unit: 'K', rows: [], csv: ${JSON.stringify(outside)} }));`
        );
        const result = await service.profileRun({
            projectFile,
            runId,
            region: 'default',
            timeId: '1',
            name: 'T',
            components: 1,
            dimensions: [0, 0, 0, 1, 0, 0, 0],
            start: [0, 0, 0],
            end: [1, 0, 0],
            stations: 3
        });
        expect(result.success).toBe(false);
        expect(result.findings[0].message).toContain('owned by this saved attempt');
    });

    it('dispatches a named patch measurement and keeps method and sign labels', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-patch-'));
        scriptedDirs.push(root);
        const { projectFile, runId, service } = savedRun(
            root,
            'patch',
            `const fs = require('fs');
const index = process.argv.indexOf('--request');
const request = JSON.parse(fs.readFileSync(process.argv[index + 1], 'utf8'));
console.log(JSON.stringify({ success: true, findings: [{ code: 'openfoam.patch-flux-source', severity: 'info', message: 'solver phi' }], timeUnit: 's', timeId: request.timeId, time: 1, area: 1, areaWeightedMean: 622, flux: 0.0875, fluxMethod: 'solver-face-flux', signConvention: request.operation + ':' + request.patch, unit: 'K' }));`
        );
        const result = await service.measureRunPatch({
            projectFile,
            runId,
            region: 'default',
            patch: 'outlet',
            timeId: '1',
            name: 'T'
        });
        expect(result).toEqual({
            success: true,
            findings: [{ severity: 'info', code: 'openfoam.patch-flux-source', message: 'solver phi' }],
            timeUnit: 's',
            timeId: '1',
            time: 1,
            area: 1,
            areaWeightedMean: 622,
            flux: 0.0875,
            fluxMethod: 'solver-face-flux',
            signConvention: 'measureRunPatch:outlet',
            unit: 'K'
        });

        const invalid = await service.measureRunPatch({
            projectFile,
            runId,
            region: 'default',
            patch: 'bad patch',
            timeId: '1',
            name: 'T'
        });
        expect(invalid.success).toBe(false);
        expect(invalid.findings[0].code).toBe('openfoam.patch-measurement-failed');
    });
});

describe('saved sweeps', () => {
    it('checks every component against the tolerance and distinguishes missing or incompatible variants', () => {
        const rows: import('../common/openfoam-sweep').SweepVerificationRow[] = [
            { index: 1, value: 0.4, timeId: '1', values: [2.01, 1.5, 1], unit: 'm/s' },
            { index: 2, value: 0.3, timeId: '1', values: [2, 1.04, 1], unit: 'm/s' },
            { index: 3, value: 0.2, timeId: '1', values: [2, 1, 1], unit: 'cm/s' },
            { index: 4, value: 0.1, timeId: '1' },
            { index: 5, value: 0.15, timeId: '1', values: [2, 1, 1], unit: 'm/s' }
        ];
        expect(compareSweepVerification('timeStep', rows, 0.05)).toBe(5);
        expect(rows.map(({ verdict }) => verdict)).toEqual(['outside', 'within', 'incompatible', 'missing', 'reference']);
    });

    it('resumes and retries isolated variants while retaining portable attempts and a stable baseline', async () => {
        const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-sweep-'));
        scriptedDirs.push(parent);
        const original = path.join(parent, 'original');
        fs.mkdirSync(original);
        const fileName = 'fftf.nuke-openfoam';
        let projectFile = path.join(original, fileName);
        const base = createDefaultOpenFOAMState('2d-fftf');
        const state = {
            ...base,
            mesh: { ...base.mesh, geometry: '2d-fftf-wedge' },
            metadata: { ...base.metadata, templateParameters: { power: 200000000, inletTemperature: 633 } }
        };
        const payload = JSON.stringify({ state });
        fs.writeFileSync(projectFile, payload);
        const service = scriptedStreamService();
        try {
            expect(await service.createSweep({ projectFile, parameter: 'slabHeight', values: [2] })).toMatchObject({ success: false });
            expect(await service.createSweep({ projectFile, parameter: 'inletTemperature', values: [1201] })).toMatchObject({
                success: false
            });
            const planned = await service.createSweep({ projectFile, parameter: 'inletTemperature', values: [630, 650, 675] });
            const sweepId = planned.sweep!.id;
            const startFirst = { projectFile, sweepId, index: 1 };
            const [first, duplicate] = await Promise.all([service.startSweepVariant(startFirst), service.startSweepVariant(startFirst)]);
            const started = [first, duplicate].find((reply) => reply.success);
            expect([first, duplicate].filter((reply) => reply.success)).toHaveLength(1);
            await pollStream(service, started!.jobId!, (status) => status === 'done');
            expect(fs.readFileSync(projectFile, 'utf8')).toBe(payload);

            const readRuns = () => listSavedRuns(projectFile, toFfnRunResult);
            const second = { projectFile, sweepId, index: 2 };
            const failed = prepareSweepAttempt(second, 'failed-job', readRuns);
            finishSavedRun(failed, { success: false, logTail: '', artifacts: [], findings: [], error: 'Toolchain unavailable' });
            const partial = (await service.listSweeps(projectFile)).sweeps[0];
            expect(partial.baselineKeff).toBe(1.01);
            expect(partial.variants[2].attempts).toEqual([]);
            expect(partial.variants[1].attempts[0]).toMatchObject({ status: 'failed', error: 'Toolchain unavailable' });
            expect(await service.startSweepVariant(second)).toMatchObject({ success: false });

            const moved = path.join(parent, 'moved');
            fs.renameSync(original, moved);
            projectFile = path.join(moved, fileName);
            fs.writeFileSync(
                projectFile,
                JSON.stringify({ state: { ...state, metadata: { ...state.metadata, templateParameters: { power: 9 } } } })
            );
            const retry = await service.startSweepVariant({
                projectFile,
                sweepId,
                index: 2,
                retryRunId: partial.variants[1].attempts[0].runId
            });
            await pollStream(service, retry.jobId!, (status) => status === 'done');
            const third = prepareSweepAttempt({ projectFile, sweepId, index: 3 }, 'third-job', readRuns);
            expect(JSON.parse(fs.readFileSync(third.snapshotFile, 'utf8')).state.metadata.templateParameters).toEqual({
                power: 200000000,
                inletTemperature: 675
            });
            finishSavedRun(third, { success: true, keff: 1.02, logTail: '', artifacts: [], findings: [] });

            const { sweeps, findings } = await service.listSweeps(projectFile);
            expect(findings).toEqual([]);
            expect(sweeps[0]).toMatchObject({ baselineIndex: 1, baselineKeff: 1.01 });
            expect(sweeps[0].variants[1].attempts.map((entry) => entry.status)).toEqual(['failed', 'succeeded']);
            expect(sweeps[0].variants[2].deltaKeff).toBeCloseTo(0.01);
            const exported = await service.exportSweep({ projectFile, sweepId, format: 'json' });
            const comparison = JSON.parse(fs.readFileSync(exported.artifact!, 'utf8'));
            expect(comparison).toMatchObject({ version: 1, unit: 'K', baselineIndex: 1 });
            expect(comparison.rows.map((row: { status: string }) => row.status)).toEqual(['succeeded', 'failed', 'succeeded', 'succeeded']);
            for (const row of comparison.rows) {
                expect(fs.existsSync(path.resolve(path.dirname(exported.artifact!), row.record))).toBe(true);
            }
            const csv = await service.exportSweep({ projectFile, sweepId, format: 'csv' });
            expect(fs.readFileSync(csv.artifact!, 'utf8')).toContain('inletTemperature,K,2,650,failed,1');
        } finally {
            service.onStop();
        }
    });

    it('requires an explicit retry after interruption and ignores incomplete staging directories', async () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-sweep-'));
        scriptedDirs.push(directory);
        const projectFile = path.join(directory, 'guided.nuke-openfoam');
        fs.writeFileSync(projectFile, JSON.stringify({ state: createDefaultOpenFOAMState() }));
        const service = new OpenFOAMBackendServiceImpl();
        const result = await service.createSweep({ projectFile, parameter: 'endTime', values: [0.5, 1] });
        const request = { projectFile, sweepId: result.sweep!.id, index: 1 };
        const readRuns = () => listSavedRuns(projectFile, toFfnRunResult);
        const first = prepareSweepAttempt(request, 'first-job', readRuns);
        fs.mkdirSync(path.join(path.dirname(first.directory), '.attempt-incomplete'));
        fs.writeFileSync(path.join(first.directory, 'run.json'), JSON.stringify({ ...first.record, ownerPid: -1 }));
        const interrupted = (await service.listSweeps(projectFile)).sweeps[0].variants[0].attempts[0];
        expect(interrupted).toMatchObject({ status: 'interrupted' });
        expect(interrupted.jobId).toBeUndefined();
        expect(() => prepareSweepAttempt(request, 'other-job', readRuns)).toThrow('explicit retry');
        const retry = prepareSweepAttempt({ ...request, retryRunId: interrupted.runId }, 'retry-job', readRuns);
        expect(retry.directory).not.toBe(first.directory);
        expect(readRuns().findings).toEqual([]);
    });

    it('records a cancelled variant and leaves the remaining variant queued', async () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-cancel-sweep-'));
        scriptedDirs.push(directory);
        const projectFile = path.join(directory, 'guided.nuke-openfoam');
        fs.writeFileSync(projectFile, JSON.stringify({ state: createDefaultOpenFOAMState() }));
        const service = scriptedStreamService();
        try {
            const { sweep } = await service.createSweep({ projectFile, parameter: 'slabHeight', values: [1, 2] });
            const started = await service.startSweepVariant({ projectFile, sweepId: sweep!.id, index: 1 });
            await pollStream(service, started.jobId!, (_status, events) => events.some((event) => event.type === 'progress'));
            expect(await service.cancelRun({ jobId: started.jobId! })).toMatchObject({ success: true, cancelled: true });
            await pollStream(
                service,
                started.jobId!,
                (status, events) => status === 'cancelled' && events.some((event) => event.type === 'error')
            );
            const [saved] = (await service.listSweeps(projectFile)).sweeps;
            expect(saved.variants[0].attempts).toMatchObject([{ status: 'cancelled' }]);
            expect(saved.variants[1].attempts).toEqual([]);
        } finally {
            service.onStop();
        }
    });
});

describe('validatePythonCommand', () => {
    it('accepts bare interpreter names for PATH lookup', () => {
        expect(validatePythonCommand('python')).toBeUndefined();
        expect(validatePythonCommand('python3')).toBeUndefined();
        expect(validatePythonCommand('python3.13')).toBeUndefined();
        expect(validatePythonCommand('node')).toContain('must be named python');
        expect(validatePythonCommand('')).toContain('No Python interpreter');
    });

    it('requires an existing python-named regular file for path commands', () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-python-'));
        scriptedDirs.push(directory);
        const python = path.join(directory, 'python3');
        fs.writeFileSync(python, 'fake interpreter');
        const other = path.join(directory, 'not-python');
        fs.writeFileSync(other, 'fake binary');
        expect(validatePythonCommand(python)).toBeUndefined();
        expect(validatePythonCommand(other)).toContain('must be named python');
        expect(validatePythonCommand(path.join(directory, 'missing', 'python'))).toContain('does not exist');
        expect(validatePythonCommand(directory)).toContain('must be named python');
    });

    it('rejects a non-interpreter command before spawning', async () => {
        const service = new ResolvedScriptService();
        const environment = await service.checkEnvironment({ pythonCommand: '/bin/echo' });
        expect(environment.success).toBe(false);
        expect(environment.findings[0].code).toBe('openfoam.invalid-python');
        const stream = await service.runCaseStream({ projectFile: '/tmp/x.nuke-openfoam', pythonCommand: 'node' });
        expect(stream.success).toBe(false);
        expect(stream.findings[0].code).toBe('openfoam.invalid-python');
    });
});

describe('resolveRunTimeoutSeconds', () => {
    it('defaults invalid values and caps valid ones at seven days', () => {
        expect(resolveRunTimeoutSeconds(undefined)).toBe(3600);
        expect(resolveRunTimeoutSeconds(7200.9)).toBe(7200);
        expect(resolveRunTimeoutSeconds(604801)).toBe(604800);
        expect(resolveRunTimeoutSeconds(0)).toBe(3600);
        expect(resolveRunTimeoutSeconds(-10)).toBe(3600);
        expect(resolveRunTimeoutSeconds(Number.NaN)).toBe(3600);
        expect(resolveRunTimeoutSeconds('60')).toBe(3600);
    });

    it('terminates a streamed run at the configured timeout', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-timeout-'));
        scriptedDirs.push(root);
        const script = path.join(root, 'slow.js');
        fs.writeFileSync(
            script,
            `const emit = (event) => process.stdout.write(JSON.stringify(event) + '\\n');
emit({ type: 'start', phase: 'running' });
setTimeout(() => emit({ type: 'done', result: { success: true, logTail: 'late', artifacts: [], findings: [] } }), 3000);`
        );
        const service = new ScriptedStreamService(script, process.execPath);
        try {
            const started = await service.runCaseStream({ projectFile: '/tmp/slow.nuke-openfoam', timeoutSeconds: 1 });
            expect(started.success).toBe(true);
            const polled = await pollStream(service, started.jobId!, (status) => status === 'error');
            const terminal = polled.events.at(-1);
            expect(terminal?.result?.findings[0]).toMatchObject({ code: 'openfoam.run-timeout' });
            expect(terminal?.message).toContain('after 1 seconds');
        } finally {
            service.onStop();
        }
    });
});

describe('request temp files', () => {
    it('writes the request with a random UUID name and private mode', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-request-'));
        scriptedDirs.push(root);
        const script = path.join(root, 'request-check.js');
        fs.writeFileSync(
            script,
            `const fs = require('fs');
const path = require('path');
const requestPath = process.argv[process.argv.indexOf('--request') + 1];
const base = path.basename(requestPath);
const mode = fs.statSync(requestPath).mode & 0o777;
const ok = /^\\.nuke-openfoam-run-request-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\\.json$/.test(base) && mode === 0o600;
console.log(JSON.stringify({ success: ok, logTail: ok ? 'ok' : 'bad ' + base + ' ' + mode.toString(8), artifacts: [], findings: [] }));`
        );
        const service = new ScriptedStreamService(script, process.execPath);
        try {
            const result = await service.runCase({ projectFile: '/tmp/done.nuke-openfoam' });
            expect(result.success).toBe(true);
            expect(result.logTail).toBe('ok');
        } finally {
            service.onStop();
        }
    });
});

describe('remote jobs', () => {
    const REMOTE_PROFILE = { host: 'cluster-a', mode: 'ssh' as const };

    function remoteProject(root: string): string {
        const project = path.join(root, 'remote.nuke-openfoam');
        const now = '2026-12-08T00:00:00.000Z';
        const state = {
            kind: 'custom',
            metadata: { name: 'Remote channel', description: '', created: now, modified: now },
            artifacts: {},
            ...benchmarkChannelPreset()
        };
        fs.writeFileSync(project, JSON.stringify({ version: '0.1.0', state }, undefined, 2));
        return project;
    }

    function remoteScript(root: string, body: string): string {
        const script = path.join(root, 'remote-bridge.js');
        fs.writeFileSync(
            script,
            `const fs = require('fs');
const request = JSON.parse(fs.readFileSync(process.argv[process.argv.indexOf('--request') + 1], 'utf8'));
void request;
${body}`
        );
        return script;
    }

    it('normalizes spawn-failure shapes to a findings array', () => {
        expect(toOpenFOAMRemoteResult({ success: false, error: 'boom' })).toMatchObject({ success: false, findings: [] });
        expect(toOpenFOAMRemoteResult(undefined).findings).toEqual([]);
        expect(
            toOpenFOAMRemoteResult({
                success: true,
                job: { state: 'running', jobId: '42', times: [], logTail: '' },
                findings: [{ severity: 'warning', code: 'openfoam.note', message: 'kept' }]
            })
        ).toMatchObject({ success: true, findings: [{ severity: 'warning', code: 'openfoam.note', message: 'kept' }] });
    });

    it('finishes the saved attempt when a submit reports failure without a job', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-remote-'));
        scriptedDirs.push(root);
        const project = remoteProject(root);
        const script = remoteScript(
            root,
            `console.log(JSON.stringify({ success: false, findings: [{ severity: 'error', code: 'openfoam.remote-job', message: 'ssh launch refused' }] }));`
        );
        const service = new ScriptedStreamService(script, process.execPath);
        const result = await service.remoteJob({ projectFile: project, action: 'submit', remoteProfile: REMOTE_PROFILE });
        expect(result.success).toBe(false);
        expect(result.findings[0]).toMatchObject({ code: 'openfoam.remote-job', message: 'ssh launch refused' });
        expect(result.runId).toBeDefined();
        const { runs } = await service.listSavedRuns(project);
        expect(runs).toHaveLength(1);
        expect(runs[0].id).toBe(result.runId);
        expect(runs[0].status).toBe('failed');
    });

    it('finishes the saved attempt when the bridge spawn fails on submit', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-remote-'));
        scriptedDirs.push(root);
        const project = remoteProject(root);
        const script = remoteScript(root, `process.stderr.write('bridge exploded'); process.exit(3);`);
        const service = new ScriptedStreamService(script, process.execPath);
        const result = await service.remoteJob({ projectFile: project, action: 'submit', remoteProfile: REMOTE_PROFILE });
        expect(result.success).toBe(false);
        expect(Array.isArray(result.findings)).toBe(true);
        expect(result.runId).toBeDefined();
        const { runs } = await service.listSavedRuns(project);
        expect(runs).toHaveLength(1);
        expect(runs[0].status).toBe('failed');
    });

    it('finishes the saved attempt when submitting throws before a launch', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-remote-'));
        scriptedDirs.push(root);
        const project = remoteProject(root);
        const script = remoteScript(root, `console.log(JSON.stringify({ success: true, findings: [] }));`);
        const service = new ScriptedStreamService(script, process.execPath);
        (service as unknown as { runRequestFile: (...args: unknown[]) => Promise<unknown> }).runRequestFile = async () => {
            throw new Error('spawn exploded');
        };
        const result = await service.remoteJob({ projectFile: project, action: 'submit', remoteProfile: REMOTE_PROFILE });
        expect(result.success).toBe(false);
        expect(result.findings[0]).toMatchObject({ code: 'openfoam.remote-job', message: 'Error: spawn exploded' });
        const { runs } = await service.listSavedRuns(project);
        expect(runs).toHaveLength(1);
        expect(runs[0].status).toBe('failed');
    });

    it('keeps a launched submission running', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-remote-'));
        scriptedDirs.push(root);
        const project = remoteProject(root);
        const script = remoteScript(
            root,
            `console.log(JSON.stringify({ success: true, job: { state: 'running', jobId: '42', times: [], logTail: '' }, findings: [] }));`
        );
        const service = new ScriptedStreamService(script, process.execPath);
        const result = await service.remoteJob({ projectFile: project, action: 'submit', remoteProfile: REMOTE_PROFILE });
        expect(result.success).toBe(true);
        const { runs } = await service.listSavedRuns(project);
        expect(runs).toHaveLength(1);
        expect(runs[0].status).toBe('running');
    });

    it('validates the optional transfer timeout without requiring it', () => {
        const base = { host: 'cluster-a', mode: 'ssh' as const };
        expect(remoteProfileProblem(base)).toBeUndefined();
        expect(remoteProfileProblem({ ...base, transferTimeoutSeconds: 60 })).toBeUndefined();
        expect(remoteProfileProblem({ ...base, transferTimeoutSeconds: 86_400 })).toBeUndefined();
        for (const value of [59, 86_401, 1800.5]) {
            expect(remoteProfileProblem({ ...base, transferTimeoutSeconds: value })).toContain('transfer timeout');
        }
    });

    it('passes a cleanup action through to the bridge for a saved attempt', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-remote-'));
        scriptedDirs.push(root);
        const project = remoteProject(root);
        const attempt = prepareSavedRun(project, undefined, { host: 'cluster-a', mode: 'ssh' });
        const runId = path.basename(attempt.directory);
        const script = remoteScript(
            root,
            `if (request.action !== 'cleanup') process.exit(4);
console.log(JSON.stringify({ success: true, cleanup: { state: 'succeeded', removed: true }, findings: [] }));`
        );
        const service = new ScriptedStreamService(script, process.execPath);
        const result = await service.remoteJob({ projectFile: project, action: 'cleanup', runId, remoteProfile: REMOTE_PROFILE });
        expect(result.success).toBe(true);
        expect(result.cleanup).toEqual({ state: 'succeeded', removed: true });
        expect(result.runId).toBe(runId);
    });

    it('normalizes a failed connection check spawn', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-remote-'));
        scriptedDirs.push(root);
        const script = remoteScript(root, `process.stderr.write('bridge exploded'); process.exit(3);`);
        const service = new ScriptedStreamService(script, process.execPath);
        const result = await service.remoteJob({
            projectFile: path.join(root, 'remote.nuke-openfoam'),
            action: 'check',
            remoteProfile: REMOTE_PROFILE
        });
        expect(result.success).toBe(false);
        expect(result.findings).toEqual([]);
    });
});

describe('summarizeResults owned-run gate', () => {
    it('summarizes a saved attempt case and rejects unowned directories', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-summary-gate-'));
        scriptedDirs.push(root);
        const project = path.join(root, 'guided.nuke-openfoam');
        fs.writeFileSync(project, JSON.stringify({ version: '0.1.0', state: createDefaultOpenFOAMState() }, undefined, 2));
        const attempt = prepareSavedRun(project);
        const caseDirectory = path.join(attempt.directory, 'case');
        fs.mkdirSync(caseDirectory, { recursive: true });
        finishSavedRun(attempt, { success: true, logTail: '', artifacts: [], findings: [] });
        const script = path.join(root, 'summary.js');
        fs.writeFileSync(script, `console.log(JSON.stringify({ success: true, keff: 1.01, artifacts: [], findings: [] }));`);
        const service = new ScriptedStreamService(script, process.execPath);

        const owned = await service.summarizeResults({ caseDirectory });
        expect(owned.success).toBe(true);
        expect(owned.keff).toBe(1.01);

        const outside = path.join(root, 'outside-case');
        fs.mkdirSync(outside, { recursive: true });
        const rejected = await service.summarizeResults({ caseDirectory: outside });
        expect(rejected.success).toBe(false);
        expect(rejected.findings[0].code).toBe('openfoam.unowned-case-directory');

        const other = path.join(root, 'other.nuke-openfoam');
        fs.writeFileSync(other, JSON.stringify({ version: '0.1.0', state: createDefaultOpenFOAMState() }, undefined, 2));
        const mismatched = await service.summarizeResults({ caseDirectory, projectFile: other });
        expect(mismatched.success).toBe(false);
        expect(mismatched.findings[0].code).toBe('openfoam.unowned-case-directory');
    });

    it('summarizes a freshly built case owned by its sibling project file', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-summary-built-'));
        scriptedDirs.push(root);
        const builtCase = path.join(root, 'guided');
        fs.mkdirSync(builtCase, { recursive: true });
        const state = createDefaultOpenFOAMState();
        state.artifacts = { ...state.artifacts, caseDirectory: builtCase };
        fs.writeFileSync(path.join(root, 'guided.nuke-openfoam'), JSON.stringify({ version: '0.1.0', state }, undefined, 2));
        const script = path.join(root, 'summary.js');
        fs.writeFileSync(script, `console.log(JSON.stringify({ success: true, keff: 1.02, artifacts: [], findings: [] }));`);
        const service = new ScriptedStreamService(script, process.execPath);

        const built = await service.summarizeResults({ caseDirectory: builtCase });
        expect(built.success).toBe(true);
        expect(built.keff).toBe(1.02);
    });

    it('summarizes a case recorded by the explicit project file elsewhere on disk', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-summary-recorded-'));
        scriptedDirs.push(root);
        const recordedCase = path.join(root, 'fixtures-case');
        fs.mkdirSync(recordedCase, { recursive: true });
        const projectDir = path.join(root, 'project');
        fs.mkdirSync(projectDir, { recursive: true });
        const state = createDefaultOpenFOAMState();
        state.artifacts = { ...state.artifacts, caseDirectory: recordedCase };
        const project = path.join(projectDir, 'recorded.nuke-openfoam');
        fs.writeFileSync(project, JSON.stringify({ version: '0.1.0', state }, undefined, 2));
        const script = path.join(root, 'summary.js');
        fs.writeFileSync(script, `console.log(JSON.stringify({ success: true, keff: 0.99736, artifacts: [], findings: [] }));`);
        const service = new ScriptedStreamService(script, process.execPath);

        const recorded = await service.summarizeResults({ caseDirectory: recordedCase, projectFile: project });
        expect(recorded.success).toBe(true);
        expect(recorded.keff).toBe(0.99736);
    });
});
