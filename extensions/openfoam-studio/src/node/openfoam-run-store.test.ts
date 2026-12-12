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
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { RunFfnCaseResult } from '../common/openfoam-studio-protocol';
import { unavailableOpenFOAMRuntimeObservations } from '../common/openfoam-runtime-provenance';
import type { OpenFOAMRuntimeObservationReport } from '../common/openfoam-runtime-provenance';
import {
    compareRunInputs,
    finishSavedRun,
    freezeAttemptRuntime,
    listSavedRuns,
    ownerIsAlive,
    prepareSavedRun,
    processStartMarker,
    readPendingRunState,
    readRemoteAttempt,
    readSavedRunEngineeringInputs,
    recordAttemptRuntimeObservation,
    updateRunDisplay
} from './openfoam-run-store';

const temporaryDirectories: string[] = [];

afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

function temporaryDirectory(): string {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-display-'));
    temporaryDirectories.push(directory);
    return directory;
}

function projectFile(directory: string): string {
    const file = path.join(directory, 'fftf.nuke-openfoam');
    const state = { templateId: '2d-fftf', solver: 'GeN-Foam', run: { processes: 1 }, artifacts: {} };
    fs.writeFileSync(file, JSON.stringify({ version: '0.1.0', state }, undefined, 2));
    return file;
}

function savedAttempt(project: string): string {
    const attempt = prepareSavedRun(project);
    fs.mkdirSync(path.join(attempt.directory, 'case'));
    fs.writeFileSync(path.join(attempt.directory, 'case', 'log.GeN-Foam'), 'solver log');
    finishSavedRun(attempt, { success: true, logTail: '', artifacts: [], findings: [] });
    return attempt.directory;
}

function normalizeResult(value: unknown): RunFfnCaseResult {
    return value as RunFfnCaseResult;
}

function displayPath(attempt: string): string {
    return path.join(attempt, 'display.json');
}

it('compares frozen template inputs and excludes display metadata', () => {
    const project = projectFile(temporaryDirectory());
    const before = savedAttempt(project);
    const payload = JSON.parse(fs.readFileSync(project, 'utf8'));
    payload.state.run.processes = 2;
    payload.state.metadata = { description: 'A project note', templateParameters: { inletTemperature: 650 } };
    fs.writeFileSync(project, JSON.stringify(payload));
    const after = savedAttempt(project);
    const { runs } = listSavedRuns(project, normalizeResult);
    const result = compareRunInputs(
        runs.find(({ id }) => id === path.basename(after))!,
        runs.find(({ id }) => id === path.basename(before))!
    );
    expect(result.changes).toEqual([
        { path: 'run.processes', reference: '1', current: '2' },
        { path: 'templateParameters', reference: '—', current: '{"inletTemperature":650}' }
    ]);
});

it('reads checked mesh measurements and ranks from the frozen attempt', () => {
    const project = projectFile(temporaryDirectory());
    const directory = savedAttempt(project);
    fs.writeFileSync(
        path.join(directory, 'case', 'log.checkMesh'),
        [
            '    cells:          1600',
            '    Max aspect ratio = 5 OK.',
            '    Mesh non-orthogonality Max: 12 average: 1',
            '    Max skewness = 0.25 OK.',
            'Mesh OK.'
        ].join('\n')
    );
    const state = JSON.parse(fs.readFileSync(project, 'utf8'));
    state.state.run.processes = 4;
    fs.writeFileSync(project, JSON.stringify(state));
    const run = listSavedRuns(project, normalizeResult).runs[0];
    expect(readSavedRunEngineeringInputs(run)).toMatchObject({
        processes: 1,
        mesh: {
            cells: 1600,
            maxAspectRatio: 5,
            maxNonOrthogonality: 12,
            maxSkewness: 0.25,
            checks: [{ state: 'passed', source: 'case/log.checkMesh' }]
        }
    });
});

describe('saved-run display metadata', () => {
    it('writes attempt-owned names and notes without changing the input snapshot', () => {
        const parent = temporaryDirectory();
        const project = projectFile(parent);
        const attempt = savedAttempt(project);
        const runId = path.basename(attempt);
        const snapshot = fs.readFileSync(path.join(attempt, 'input.json'));
        const caseLog = fs.readFileSync(path.join(attempt, 'case', 'log.GeN-Foam'));

        const result = updateRunDisplay({
            projectFile: project,
            runId,
            name: '  Baseline  ',
            notes: '  compare with reference\nsecond line  '
        });

        expect(result).toEqual({
            success: true,
            findings: [],
            displayName: 'Baseline',
            notes: 'compare with reference\nsecond line'
        });
        expect(fs.readFileSync(displayPath(attempt), 'utf8')).toBe(
            JSON.stringify({ version: 1, name: 'Baseline', notes: 'compare with reference\nsecond line' }, undefined, 2)
        );
        expect(fs.statSync(displayPath(attempt)).mode & 0o777).toBe(0o600);
        expect(fs.readFileSync(path.join(attempt, 'input.json'))).toEqual(snapshot);
        expect(fs.readFileSync(path.join(attempt, 'case', 'log.GeN-Foam'))).toEqual(caseLog);

        const listed = listSavedRuns(project, normalizeResult);
        expect(listed.findings).toEqual([]);
        expect(listed.runs).toHaveLength(1);
        expect(listed.runs[0]).toMatchObject({ displayName: 'Baseline', notes: 'compare with reference\nsecond line' });
    });

    it('merges one field at a time with the current contents', () => {
        const parent = temporaryDirectory();
        const project = projectFile(parent);
        const attempt = savedAttempt(project);
        const runId = path.basename(attempt);

        expect(updateRunDisplay({ projectFile: project, runId, name: 'Reference' }).displayName).toBe('Reference');
        expect(updateRunDisplay({ projectFile: project, runId, notes: 'kept note' })).toMatchObject({
            success: true,
            displayName: 'Reference',
            notes: 'kept note'
        });
        expect(updateRunDisplay({ projectFile: project, runId, name: 'Renamed' })).toMatchObject({
            success: true,
            displayName: 'Renamed',
            notes: 'kept note'
        });
        expect(JSON.parse(fs.readFileSync(displayPath(attempt), 'utf8'))).toEqual({
            version: 1,
            name: 'Renamed',
            notes: 'kept note'
        });
    });

    it('clears fields and removes display.json when both are empty', () => {
        const parent = temporaryDirectory();
        const project = projectFile(parent);
        const attempt = savedAttempt(project);
        const runId = path.basename(attempt);

        updateRunDisplay({ projectFile: project, runId, name: 'Reference', notes: 'note' });
        const clearedName = updateRunDisplay({ projectFile: project, runId, name: '   ' });
        expect(clearedName).toEqual({ success: true, findings: [], notes: 'note' });
        expect(fs.existsSync(displayPath(attempt))).toBe(true);

        const cleared = updateRunDisplay({ projectFile: project, runId, notes: '' });
        expect(cleared).toEqual({ success: true, findings: [] });
        expect(fs.existsSync(displayPath(attempt))).toBe(false);
        expect(listSavedRuns(project, normalizeResult).runs[0].displayName).toBeUndefined();
    });

    it('keeps listing a run with malformed display metadata and reports a warning', () => {
        const parent = temporaryDirectory();
        const project = projectFile(parent);
        const attempt = savedAttempt(project);
        fs.writeFileSync(displayPath(attempt), '{ not json');

        const listed = listSavedRuns(project, normalizeResult);
        expect(listed.success).toBe(true);
        expect(listed.runs).toHaveLength(1);
        expect(listed.runs[0].displayName).toBeUndefined();
        expect(listed.findings).toEqual([expect.objectContaining({ severity: 'warning', code: 'openfoam.run-display-unreadable' })]);

        updateRunDisplay({ projectFile: project, runId: path.basename(attempt), name: 'Recovered' });
        expect(listSavedRuns(project, normalizeResult).findings).toEqual([]);
    });

    it('rejects traversal, unsafe run ids, invalid fields, and escaping symlinks', () => {
        const parent = temporaryDirectory();
        const project = projectFile(parent);
        const attempt = savedAttempt(project);
        const runId = path.basename(attempt);
        const outside = path.join(parent, 'outside.json');
        fs.writeFileSync(outside, 'outside');

        expect(updateRunDisplay({ projectFile: project, runId: '../outside', name: 'x' }).success).toBe(false);
        expect(updateRunDisplay({ projectFile: project, runId: '.hidden', name: 'x' }).success).toBe(false);
        expect(updateRunDisplay({ projectFile: project, runId: 'a'.repeat(101), name: 'x' }).success).toBe(false);
        expect(updateRunDisplay({ projectFile: project, runId: 'not a run', name: 'x' }).success).toBe(false);
        expect(updateRunDisplay({ projectFile: project, runId, name: 'bad\nname' }).success).toBe(false);
        expect(updateRunDisplay({ projectFile: project, runId, name: 'a'.repeat(81) }).success).toBe(false);
        expect(updateRunDisplay({ projectFile: project, runId, notes: 'a'.repeat(2001) }).success).toBe(false);
        expect(fs.existsSync(displayPath(attempt))).toBe(false);

        fs.symlinkSync(outside, displayPath(attempt));
        const linked = updateRunDisplay({ projectFile: project, runId, name: 'Escaped' });
        expect(linked.success).toBe(false);
        expect(fs.readFileSync(outside, 'utf8')).toBe('outside');

        fs.unlinkSync(displayPath(attempt));
        fs.symlinkSync(parent, path.join(path.dirname(attempt), 'linked-attempt'));
        expect(updateRunDisplay({ projectFile: project, runId: 'linked-attempt', name: 'x' }).success).toBe(false);
    });

    it('rejects projects that are not saved .nuke-openfoam files', () => {
        const parent = temporaryDirectory();
        const project = projectFile(parent);
        const attempt = savedAttempt(project);
        const other = path.join(parent, 'case.txt');
        fs.writeFileSync(other, '{}');
        expect(updateRunDisplay({ projectFile: other, runId: path.basename(attempt), name: 'x' }).success).toBe(false);
        expect(updateRunDisplay({ projectFile: path.join(parent, 'missing.nuke-openfoam'), runId: 'x', name: 'x' }).success).toBe(false);
    });
});

describe('run record writes and stale running records', () => {
    it('does not let a stale fixed-name temp file wedge later record writes', () => {
        const project = projectFile(temporaryDirectory());
        const attempt = prepareSavedRun(project);
        // Simulate a crashed write that left the old fixed-name temp file behind.
        fs.writeFileSync(path.join(attempt.directory, '.run.json.tmp'), 'partial');

        const launch = {
            solver: 'GeN-Foam',
            executionMode: 'local',
            processes: 1,
            toolchain: { state: 'ambient' }
        } as const;
        expect(freezeAttemptRuntime(attempt, launch)).toBe(true);

        const finished = finishSavedRun(attempt, { success: true, logTail: '', artifacts: [], findings: [] });
        expect(finished.findings).toEqual([]);
        const record = JSON.parse(fs.readFileSync(path.join(attempt.directory, 'run.json'), 'utf8'));
        expect(record.status).toBe('succeeded');
        expect(record.runtime?.launch).toEqual(launch);
        const leftovers = fs.readdirSync(attempt.directory).filter((name) => name.endsWith('.tmp') && name !== '.run.json.tmp');
        expect(leftovers).toEqual([]);
    });

    it('marks a stale remote running attempt interrupted only when its owner is gone', () => {
        const project = projectFile(temporaryDirectory());
        fs.writeFileSync(
            project,
            JSON.stringify({
                version: '0.1.0',
                state: {
                    kind: 'custom',
                    solver: 'icoFoam',
                    processes: 1,
                    metadata: { name: 'remote' },
                    artifacts: { caseDirectory: 'case' }
                }
            })
        );
        const target = { host: 'cluster-a', mode: 'ssh' } as const;
        const stale = prepareSavedRun(project, undefined, target);
        const staleRecord = JSON.parse(fs.readFileSync(path.join(stale.directory, 'run.json'), 'utf8'));
        fs.writeFileSync(path.join(stale.directory, 'run.json'), JSON.stringify({ ...staleRecord, ownerPid: -1 }));
        const live = prepareSavedRun(project, undefined, target);

        const runs = listSavedRuns(project, normalizeResult).runs;
        const staleRun = runs.find(({ id }) => id === path.basename(stale.directory));
        const liveRun = runs.find(({ id }) => id === path.basename(live.directory));
        expect(staleRun).toMatchObject({ status: 'interrupted', remote: target });
        expect(liveRun).toMatchObject({ status: 'running', remote: target });
    });

    it('marks a stale local running attempt interrupted when its owner is gone', () => {
        const project = projectFile(temporaryDirectory());
        const attempt = prepareSavedRun(project);
        const record = JSON.parse(fs.readFileSync(path.join(attempt.directory, 'run.json'), 'utf8'));
        fs.writeFileSync(path.join(attempt.directory, 'run.json'), JSON.stringify({ ...record, ownerPid: -1 }));
        const [run] = listSavedRuns(project, normalizeResult).runs;
        expect(run.status).toBe('interrupted');
    });
});

describe('owner pid start-time liveness', () => {
    it('reads a stable Linux start marker for this process', () => {
        if (process.platform === 'linux') {
            const marker = processStartMarker(process.pid);
            expect(marker).toMatch(/^\d+$/);
            expect(processStartMarker(process.pid)).toBe(marker);
        } else {
            expect(processStartMarker(process.pid)).toBeUndefined();
        }
        expect(processStartMarker(-1)).toBeUndefined();
    });

    it('records the owner start marker at creation when readable', () => {
        const attempt = prepareSavedRun(projectFile(temporaryDirectory()));
        const record = JSON.parse(fs.readFileSync(path.join(attempt.directory, 'run.json'), 'utf8'));
        expect(record.ownerPid).toBe(process.pid);
        if (process.platform === 'linux') {
            expect(record.ownerStartedAt).toBe(processStartMarker(process.pid));
        } else {
            expect(record.ownerStartedAt).toBeUndefined();
        }
    });

    it('treats a mismatched marker as a reused pid even though the pid lives', () => {
        const record = { ownerPid: process.pid, ownerStartedAt: '111' };
        expect(ownerIsAlive(record, () => '222')).toBe(false);
        expect(ownerIsAlive(record, () => '111')).toBe(true);
        expect(ownerIsAlive(record, () => undefined)).toBe(true);
        // Legacy records without a marker keep pid-only behaviour.
        expect(ownerIsAlive({ ownerPid: process.pid }, () => '222')).toBe(true);
        expect(ownerIsAlive({ ownerPid: -1 })).toBe(false);
    });

    it('marks a running attempt interrupted on pid reuse and keeps it running on a match', () => {
        const project = projectFile(temporaryDirectory());
        const attempt = prepareSavedRun(project);
        const file = path.join(attempt.directory, 'run.json');
        const record = JSON.parse(fs.readFileSync(file, 'utf8'));
        fs.writeFileSync(file, JSON.stringify({ ...record, ownerPid: process.pid, ownerStartedAt: '111' }));
        expect(listSavedRuns(project, normalizeResult, () => '222').runs[0].status).toBe('interrupted');
        expect(listSavedRuns(project, normalizeResult, () => '111').runs[0].status).toBe('running');
    });

    it('keeps pid-only liveness for a legacy record without a marker', () => {
        const project = projectFile(temporaryDirectory());
        const attempt = prepareSavedRun(project);
        const file = path.join(attempt.directory, 'run.json');
        const record = JSON.parse(fs.readFileSync(file, 'utf8'));
        delete record.ownerStartedAt;
        fs.writeFileSync(file, JSON.stringify({ ...record, ownerPid: process.pid }));
        expect(listSavedRuns(project, normalizeResult, () => '222').runs[0].status).toBe('running');
    });
});

describe('attempt runtime provenance', () => {
    function observedReport(overrides: Partial<OpenFOAMRuntimeObservationReport> = {}): OpenFOAMRuntimeObservationReport {
        return {
            version: 1,
            source: 'bridge',
            capturedAt: '2026-12-09T10:00:05.000Z',
            solverDistribution: { status: 'observed', value: 'esi' },
            solverVersion: { status: 'observed', value: 'v2606' },
            pythonBridge: {
                pythonVersion: { status: 'observed', value: '3.13.5' },
                ffnVersion: { status: 'observed', value: 'v2512' }
            },
            ...overrides
        };
    }

    const launch = {
        solver: 'GeN-Foam',
        executionMode: 'local',
        processes: 1,
        toolchain: { state: 'ambient' }
    } as const;

    it('freezes the launch once and preserves it across finish and project changes', () => {
        const project = projectFile(temporaryDirectory());
        const attempt = prepareSavedRun(project);
        const state = readPendingRunState(attempt);
        expect('templateId' in state ? state.templateId : undefined).toBe('2d-fftf');
        expect(freezeAttemptRuntime(attempt, launch, '2026-12-09T10:00:00.000Z')).toBe(true);
        expect(freezeAttemptRuntime(attempt, { ...launch, processes: 4 })).toBe(false);

        const payload = JSON.parse(fs.readFileSync(project, 'utf8'));
        payload.state.run.processes = 8;
        payload.state.toolchainId = 'openfoam-v2506';
        fs.writeFileSync(project, JSON.stringify(payload));

        finishSavedRun(attempt, {
            success: true,
            logTail: '',
            artifacts: [],
            findings: [],
            runtimeObservation: observedReport()
        });
        const [run] = listSavedRuns(project, normalizeResult).runs;
        expect(run.runtime).toMatchObject({
            version: 1,
            capturedAt: '2026-12-09T10:00:00.000Z',
            launch,
            observations: observedReport()
        });
        expect(readSavedRunEngineeringInputs(run).runtime).toEqual(run.runtime);
    });

    it('keeps older attempts without a runtime record readable', () => {
        const project = projectFile(temporaryDirectory());
        savedAttempt(project);
        const [run] = listSavedRuns(project, normalizeResult).runs;
        expect(run.runtime).toBeUndefined();
        expect(run.status).toBe('succeeded');
        expect(run.result).toBeDefined();
        expect(listSavedRuns(project, normalizeResult).success).toBe(true);
    });

    it('ignores an invalid runtime record without hiding the attempt', () => {
        const project = projectFile(temporaryDirectory());
        const directory = savedAttempt(project);
        const file = path.join(directory, 'run.json');
        const record = JSON.parse(fs.readFileSync(file, 'utf8'));
        record.runtime = { version: 99, capturedAt: '2026-12-09T10:00:00.000Z', launch };
        fs.writeFileSync(file, JSON.stringify(record));

        const result = listSavedRuns(project, normalizeResult);
        expect(result.success).toBe(true);
        expect(result.runs).toHaveLength(1);
        expect(result.runs[0].runtime).toBeUndefined();
        expect(result.runs[0].result).toBeDefined();
        expect(result.findings).toContainEqual(
            expect.objectContaining({ severity: 'warning', code: 'openfoam.runtime-record-unreadable' })
        );
    });

    it('drops an invalid runtime record when reconnecting without losing the attempt', () => {
        const project = projectFile(temporaryDirectory());
        fs.writeFileSync(
            project,
            JSON.stringify({
                version: '0.1.0',
                state: {
                    kind: 'custom',
                    solver: 'icoFoam',
                    processes: 1,
                    metadata: { name: 'remote' },
                    artifacts: { caseDirectory: 'case' }
                }
            })
        );
        const target = { host: 'cluster-a', mode: 'ssh' } as const;
        const attempt = prepareSavedRun(project, undefined, target);
        const file = path.join(attempt.directory, 'run.json');
        const record = JSON.parse(fs.readFileSync(file, 'utf8'));
        record.runtime = { version: 1, launch: { executionMode: 'local' } };
        fs.writeFileSync(file, JSON.stringify(record));

        const reopened = readRemoteAttempt(project, path.basename(attempt.directory), target);
        expect(reopened.record.runtime).toBeUndefined();
        finishSavedRun(reopened, { success: false, logTail: '', artifacts: [], findings: [] });
        expect(listSavedRuns(project, normalizeResult).runs).toHaveLength(1);
    });

    it('reads a partial launch record without inventing observations', () => {
        const project = projectFile(temporaryDirectory());
        const directory = savedAttempt(project);
        const file = path.join(directory, 'run.json');
        const record = JSON.parse(fs.readFileSync(file, 'utf8'));
        record.runtime = { version: 1, capturedAt: '2026-12-09T10:00:00.000Z', launch };
        fs.writeFileSync(file, JSON.stringify(record));

        const [run] = listSavedRuns(project, normalizeResult).runs;
        expect(run.runtime?.launch).toEqual(launch);
        expect(run.runtime?.observations).toBeUndefined();
    });

    it('attaches a late remote observation only to the matching frozen attempt', () => {
        const project = projectFile(temporaryDirectory());
        const remoteState = {
            version: '0.1.0',
            state: { kind: 'custom', solver: 'icoFoam', processes: 1, metadata: { name: 'remote' }, artifacts: { caseDirectory: 'case' } }
        };
        fs.writeFileSync(project, JSON.stringify(remoteState));
        const attempt = prepareSavedRun(project, undefined, { host: 'cluster-a', mode: 'slurm' });
        const remoteLaunch = { ...launch, executionMode: 'slurm' } as const;
        freezeAttemptRuntime(attempt, remoteLaunch, '2026-12-09T10:00:00.000Z');

        expect(recordAttemptRuntimeObservation(attempt, { version: 1 })).toBe(false);
        expect(recordAttemptRuntimeObservation(attempt, unavailableOpenFOAMRuntimeObservations('not-collected', 'remote-job'))).toBe(true);
        const remote = observedReport({
            source: 'remote-job',
            capturedAt: '2026-12-09T10:01:00.000Z',
            pythonBridge: {
                pythonVersion: { status: 'unavailable', reason: 'not-collected' },
                ffnVersion: { status: 'unavailable', reason: 'not-collected' }
            }
        });
        expect(recordAttemptRuntimeObservation(attempt, remote)).toBe(true);

        finishSavedRun(attempt, { success: true, logTail: '', artifacts: [], findings: [] });
        const [run] = listSavedRuns(project, normalizeResult).runs;
        expect(run.runtime?.launch).toEqual(remoteLaunch);
        expect(run.runtime?.observations).toEqual(remote);
    });

    it('records explicit unavailable observations for a finish without a report', () => {
        const project = projectFile(temporaryDirectory());
        const attempt = prepareSavedRun(project);
        freezeAttemptRuntime(attempt, launch);
        finishSavedRun(attempt, { success: true, logTail: '', artifacts: [], findings: [] });
        const [run] = listSavedRuns(project, normalizeResult).runs;
        expect(run.runtime?.observations).toMatchObject({
            source: 'bridge',
            solverDistribution: { status: 'unavailable', reason: 'not-reported' },
            solverVersion: { status: 'unavailable', reason: 'not-reported' }
        });
    });

    it('marks a launch failure without fabricating the ambient environment', () => {
        const project = projectFile(temporaryDirectory());
        const attempt = prepareSavedRun(project);
        freezeAttemptRuntime(attempt, launch);
        finishSavedRun(attempt, {
            success: false,
            logTail: '',
            artifacts: [],
            findings: [{ severity: 'error', code: 'openfoam.source-script-failed', message: 'source failed' }]
        });
        const [run] = listSavedRuns(project, normalizeResult).runs;
        expect(run.status).toBe('failed');
        expect(run.runtime?.observations?.solverVersion).toEqual({ status: 'unavailable', reason: 'launch-failed' });
    });

    it('never creates a runtime record for a historical attempt at finish time', () => {
        const project = projectFile(temporaryDirectory());
        const attempt = prepareSavedRun(project);
        finishSavedRun(attempt, {
            success: false,
            logTail: '',
            artifacts: [],
            findings: [{ severity: 'error', code: 'openfoam.source-script-failed', message: 'source failed' }]
        });
        const [run] = listSavedRuns(project, normalizeResult).runs;
        expect(run.runtime).toBeUndefined();
    });
});
