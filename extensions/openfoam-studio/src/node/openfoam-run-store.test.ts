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
import {
    compareRunInputs,
    finishSavedRun,
    listSavedRuns,
    prepareSavedRun,
    readSavedRunEngineeringInputs,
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
