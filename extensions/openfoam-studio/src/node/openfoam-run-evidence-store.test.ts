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

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { OpenFOAMRunEvidence } from '../common/openfoam-evidence';
import {
    OPENFOAM_RUN_EVIDENCE_MAX_BYTES,
    ensureRunEvidence,
    readRunEvidence,
    runEvidenceFile,
    writeRunEvidence
} from './openfoam-run-evidence-store';

const temporary: string[] = [];

function tempDirectory(): string {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-evidence-'));
    temporary.push(directory);
    return directory;
}

function sample(runId = 'run-1'): OpenFOAMRunEvidence {
    return {
        version: 1,
        runId,
        generatedAt: '2026-12-08T10:10:00.000Z',
        status: 'succeeded',
        assessments: [{ id: 'completion', label: 'Completion', state: 'passed' }],
        findings: [
            {
                severity: 'warning',
                code: 'openfoam.log-checkmesh-failed',
                stage: 'mesh',
                scope: 'attempt',
                message: 'checkMesh reported failed mesh checks.',
                location: { kind: 'log', log: 'case/log.checkMesh', line: 12 }
            }
        ],
        references: [{ path: 'case/log.checkMesh', role: 'log' }]
    };
}

function projectFixture(): { projectFile: string; runs: string; attempt: string } {
    const root = tempDirectory();
    const projectFile = path.join(root, 'channel.nuke-openfoam');
    fs.writeFileSync(projectFile, JSON.stringify({ version: '0.1.0', state: { kind: 'custom' } }));
    const runs = path.join(root, 'channel.runs');
    const attempt = path.join(runs, 'run-1');
    fs.mkdirSync(attempt, { recursive: true });
    fs.writeFileSync(
        path.join(attempt, 'run.json'),
        JSON.stringify({
            version: 1,
            ownerPid: process.pid,
            startedAt: '2026-12-08T10:00:00.000Z',
            finishedAt: '2026-12-08T10:10:00.000Z',
            status: 'succeeded',
            result: { success: true, logTail: '', artifacts: [], findings: [] }
        })
    );
    return { projectFile, runs, attempt };
}

afterEach(() => {
    for (const directory of temporary.splice(0)) {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

describe('attempt-owned run evidence store', () => {
    it('writes and reads a valid envelope atomically', () => {
        const directory = tempDirectory();
        writeRunEvidence(directory, sample());
        expect(readRunEvidence(directory)).toEqual(sample());
        expect(runEvidenceFile(directory)).toBe(path.join(fs.realpathSync(directory), 'evidence.json'));
        expect(fs.readdirSync(directory)).toEqual(['evidence.json']);
    });

    it('treats an absent file as unavailable', () => {
        expect(readRunEvidence(tempDirectory())).toBeUndefined();
        expect(readRunEvidence(path.join(os.tmpdir(), 'missing-nuke-openfoam-evidence'))).toBeUndefined();
    });

    it('treats corrupt and older-version files as absent', () => {
        const corrupt = tempDirectory();
        fs.writeFileSync(path.join(corrupt, 'evidence.json'), '{ not json');
        expect(readRunEvidence(corrupt)).toBeUndefined();

        const older = tempDirectory();
        fs.writeFileSync(path.join(older, 'evidence.json'), JSON.stringify({ ...sample(), version: 0 }));
        expect(readRunEvidence(older)).toBeUndefined();

        const oversized = tempDirectory();
        fs.writeFileSync(
            path.join(oversized, 'evidence.json'),
            JSON.stringify({ ...sample(), padding: 'x'.repeat(OPENFOAM_RUN_EVIDENCE_MAX_BYTES) })
        );
        expect(readRunEvidence(oversized)).toBeUndefined();
    });

    it('rejects an evidence symlink that escapes the attempt', () => {
        const directory = tempDirectory();
        const outside = path.join(tempDirectory(), 'outside.json');
        fs.writeFileSync(outside, JSON.stringify(sample()));
        fs.symlinkSync(outside, path.join(directory, 'evidence.json'));
        expect(readRunEvidence(directory)).toBeUndefined();
        expect(() => writeRunEvidence(directory, sample())).toThrow();
    });

    it('keeps the last completed rewrite valid without leaving temporary files', () => {
        const directory = tempDirectory();
        writeRunEvidence(directory, { ...sample(), generatedAt: '2026-12-08T10:11:00.000Z' });
        writeRunEvidence(directory, { ...sample(), generatedAt: '2026-12-08T10:12:00.000Z' });
        expect(readRunEvidence(directory)?.generatedAt).toBe('2026-12-08T10:12:00.000Z');
        expect(fs.readdirSync(directory).filter((name) => name.includes('.tmp'))).toEqual([]);
    });

    it('rejects attempt-external references and oversized payloads', () => {
        const directory = tempDirectory();
        expect(() => writeRunEvidence(directory, { ...sample(), references: [{ path: '../escape.log', role: 'log' }] })).toThrow();
        const oversized: OpenFOAMRunEvidence = {
            ...sample(),
            findings: Array.from({ length: 180 }, (_, index) => ({
                severity: 'info' as const,
                code: 'openfoam.fixture',
                stage: 'setup' as const,
                scope: 'attempt' as const,
                message: `${index} ${'x'.repeat(1800)}`
            }))
        };
        expect(Buffer.byteLength(JSON.stringify(oversized))).toBeGreaterThan(OPENFOAM_RUN_EVIDENCE_MAX_BYTES);
        expect(() => writeRunEvidence(directory, oversized)).toThrow();
    });
});

describe('derived attempt evidence', () => {
    it('resolves one saved attempt through run.json and writes derived evidence once', () => {
        const { projectFile, attempt } = projectFixture();
        let calls = 0;
        const first = ensureRunEvidence(projectFile, 'run-1', () => {
            calls += 1;
            return sample('run-1');
        });
        expect(first?.runId).toBe('run-1');
        expect(calls).toBe(1);
        expect(readRunEvidence(attempt)?.runId).toBe('run-1');

        const second = ensureRunEvidence(projectFile, 'run-1', () => {
            calls += 1;
            return sample('run-1');
        });
        expect(second?.runId).toBe('run-1');
        expect(calls).toBe(1);
    });

    it('forces the attempt id onto derived evidence and replaces a corrupt file', () => {
        const { projectFile, attempt } = projectFixture();
        fs.writeFileSync(path.join(attempt, 'evidence.json'), 'corrupt');
        const result = ensureRunEvidence(projectFile, 'run-1', () => sample('other-run'));
        expect(result?.runId).toBe('run-1');
        expect(readRunEvidence(attempt)?.runId).toBe('run-1');
    });

    it('rejects traversal, unknown attempts, and invalid records', () => {
        const { projectFile, attempt } = projectFixture();
        let calls = 0;
        const derive = (): OpenFOAMRunEvidence => {
            calls += 1;
            return sample('run-1');
        };
        expect(ensureRunEvidence(projectFile, '../run-1', derive)).toBeUndefined();
        expect(ensureRunEvidence(projectFile, 'missing-run', derive)).toBeUndefined();
        fs.writeFileSync(path.join(attempt, 'run.json'), JSON.stringify({ version: 2, status: 'succeeded' }));
        expect(ensureRunEvidence(projectFile, 'run-1', derive)).toBeUndefined();
        expect(calls).toBe(0);
    });

    it('does not create evidence for a project without a run store', () => {
        const root = tempDirectory();
        const projectFile = path.join(root, 'empty.nuke-openfoam');
        fs.writeFileSync(projectFile, JSON.stringify({ version: '0.1.0', state: {} }));
        expect(ensureRunEvidence(projectFile, 'run-1', () => sample())).toBeUndefined();
    });
});
