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
import type { OpenFOAMEngineeringReportPayload } from '../common/openfoam-benchmark';
import { buildEngineeringReport } from '../browser/widgets/openfoam-engineering-report';
import { OPENFOAM_REPORT_FILES, engineeringReportDirectory, readEngineeringReport, writeEngineeringReport } from './openfoam-report-writer';

const temporaryDirectories: string[] = [];
const runId = '11111111-1111-4111-8111-111111111111';
const sweepId = '22222222-2222-4222-8222-222222222222';

afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

function temporaryDirectory(): string {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-report-'));
    temporaryDirectories.push(directory);
    return directory;
}

function fixture(): OpenFOAMEngineeringReportPayload {
    return JSON.parse(
        fs.readFileSync(path.join(__dirname, '../../tests/fixtures/benchmarks/engineering-report-payload.json'), 'utf8')
    ) as OpenFOAMEngineeringReportPayload;
}

function project(directory: string): string {
    const file = path.join(directory, 'channel.nuke-openfoam');
    fs.writeFileSync(file, JSON.stringify({ version: '0.1.0', state: { kind: 'custom', metadata: { name: 'channel' } } }, undefined, 2));
    return file;
}

function runAttempt(projectFile: string, id = runId): string {
    const root = projectFile.slice(0, -'.nuke-openfoam'.length) + '.runs';
    const directory = path.join(root, id);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'run.json'), JSON.stringify({ version: 1 }));
    fs.writeFileSync(path.join(directory, 'input.json'), JSON.stringify({ version: '0.1.0', state: {} }));
    return directory;
}

function sweepPlan(): unknown {
    const now = '2026-01-01T00:00:00.000Z';
    return {
        version: 1,
        parameter: 'meshRefinement',
        values: [1, 2, 4],
        createdAt: now,
        base: {
            kind: 'custom',
            metadata: { name: 'channel', description: '', created: now, modified: now },
            solver: 'buoyantPimpleFoam',
            mesh: { kind: 'block', size: [0.1, 0.02, 0.02], cells: [10, 5, 5] },
            patches: [
                { name: 'inlet', role: 'inlet' },
                { name: 'outlet', role: 'outlet' },
                { name: 'wall', role: 'wall' }
            ],
            thermal: {
                density: 1000,
                heatCapacity: 4180,
                conductivity: 0.6,
                initialTemperature: 300,
                inletTemperature: 300,
                inletK: 0.001,
                inletOmega: 1
            },
            viscosity: 1e-6,
            initialVelocity: [0.001, 0, 0],
            initialPressure: 101325,
            inletVelocity: [0.001, 0, 0],
            outletPressure: 101325,
            processes: 1,
            endTime: 1,
            deltaT: 0.1,
            writeInterval: 0.5,
            artifacts: {}
        }
    };
}

function sweepAttempt(projectFile: string, id = sweepId): string {
    const root = projectFile.slice(0, -'.nuke-openfoam'.length) + '.runs';
    const directory = path.join(root, '.sweeps', id);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'plan.json'), JSON.stringify(sweepPlan(), undefined, 2));
    return directory;
}

function artifacts(payload = fixture()): { html: string; json: string } {
    return buildEngineeringReport(payload);
}

describe('writeEngineeringReport', () => {
    it('writes a private report pair inside one owned attempt', () => {
        const directory = temporaryDirectory();
        const projectFile = project(directory);
        const attempt = runAttempt(projectFile);
        const report = artifacts();
        const result = writeEngineeringReport({ projectFile, runId, ...report });
        expect(result.success).toBe(true);
        expect(result.relative).toEqual({ html: OPENFOAM_REPORT_FILES.html, json: OPENFOAM_REPORT_FILES.json });
        expect(result.htmlPath).toBe(path.join(attempt, OPENFOAM_REPORT_FILES.html));
        expect(result.jsonPath).toBe(path.join(attempt, OPENFOAM_REPORT_FILES.json));
        expect(fs.readFileSync(result.htmlPath!, 'utf8')).toBe(report.html);
        expect(fs.readFileSync(result.jsonPath!, 'utf8')).toBe(report.json);
        expect(fs.statSync(result.htmlPath!).mode & 0o777).toBe(0o600);
        expect(fs.statSync(result.jsonPath!).mode & 0o777).toBe(0o600);
        expect(fs.readdirSync(attempt).filter((name) => name.startsWith('.report-'))).toEqual([]);
    });

    it('writes inside an owned sweep directory', () => {
        const directory = temporaryDirectory();
        const projectFile = project(directory);
        const sweep = sweepAttempt(projectFile);
        const report = artifacts();
        const result = writeEngineeringReport({ projectFile, sweepId, ...report });
        expect(result.findings).toEqual([]);
        expect(result.success).toBe(true);
        expect(result.htmlPath).toBe(path.join(sweep, OPENFOAM_REPORT_FILES.html));
        expect(fs.existsSync(result.jsonPath!)).toBe(true);
        expect(engineeringReportDirectory({ projectFile, sweepId })).toBe(sweep);
    });

    it('replaces the pair on repeated export and leaves unrelated files alone', () => {
        const directory = temporaryDirectory();
        const projectFile = project(directory);
        const attempt = runAttempt(projectFile);
        const unrelated = path.join(attempt, 'notes.txt');
        fs.writeFileSync(unrelated, 'keep me');
        const first = artifacts();
        expect(writeEngineeringReport({ projectFile, runId, ...first }).success).toBe(true);
        const secondPayload = fixture();
        secondPayload.title = 'Second review';
        const second = artifacts(secondPayload);
        const result = writeEngineeringReport({ projectFile, runId, ...second });
        expect(result.success).toBe(true);
        expect(fs.readFileSync(unrelated, 'utf8')).toBe('keep me');
        expect(fs.readFileSync(result.jsonPath!, 'utf8')).toBe(second.json);
        expect(fs.readFileSync(result.jsonPath!, 'utf8')).toContain('Second review');
        expect(fs.readdirSync(attempt).filter((name) => name.includes('.tmp'))).toEqual([]);
    });

    it('writes a report with a named gap when the selected chart is missing', () => {
        const directory = temporaryDirectory();
        const projectFile = project(directory);
        runAttempt(projectFile);
        const payload = fixture();
        delete payload.chart;
        payload.gaps = [
            { id: 'chart', label: 'Selected chart unavailable', detail: 'The viewer capture was not retained for this attempt.' }
        ];
        const report = buildEngineeringReport(payload);
        const result = writeEngineeringReport({ projectFile, runId, ...report });
        expect(result.success).toBe(true);
        const reopened = JSON.parse(readEngineeringReport({ projectFile, runId }).json!) as OpenFOAMEngineeringReportPayload;
        expect(reopened.chart).toBeUndefined();
        expect(reopened.gaps?.map((gap) => gap.id)).toContain('chart');
        expect(fs.readFileSync(result.htmlPath!, 'utf8')).toContain('Selected chart unavailable');
    });

    it('reopens the recorded evidence and keeps the JSON version readable', () => {
        const directory = temporaryDirectory();
        const projectFile = project(directory);
        runAttempt(projectFile);
        expect(writeEngineeringReport({ projectFile, runId, ...artifacts() }).success).toBe(true);
        const reopened = readEngineeringReport({ projectFile, runId });
        expect(reopened.success).toBe(true);
        const stored = JSON.parse(reopened.json!) as OpenFOAMEngineeringReportPayload;
        expect(stored.version).toBe(1);
        expect(stored.title).toBe('Laminar channel review');
        expect(stored.gaps?.map((gap) => gap.id)).toContain('residual-history');
    });

    it('resolves a moved project from its current run store', () => {
        const firstDirectory = temporaryDirectory();
        const firstProject = project(firstDirectory);
        runAttempt(firstProject);
        expect(writeEngineeringReport({ projectFile: firstProject, runId, ...artifacts() }).success).toBe(true);
        const secondDirectory = temporaryDirectory();
        const movedProject = project(secondDirectory);
        fs.cpSync(firstProject.slice(0, -'.nuke-openfoam'.length) + '.runs', movedProject.slice(0, -'.nuke-openfoam'.length) + '.runs', {
            recursive: true
        });
        const result = writeEngineeringReport({ projectFile: movedProject, runId, ...artifacts(fixture()) });
        expect(result.success).toBe(true);
        expect(result.htmlPath).toContain(secondDirectory);
        expect(fs.existsSync(path.join(secondDirectory, 'channel.runs', runId, OPENFOAM_REPORT_FILES.html))).toBe(true);
    });

    it('rejects traversal, absolute IDs, and symlinked attempts', () => {
        const directory = temporaryDirectory();
        const projectFile = project(directory);
        runAttempt(projectFile);
        const report = artifacts();
        for (const bad of ['../escape', '..', '/tmp/escape', 'not-a-run']) {
            const result = writeEngineeringReport({ projectFile, runId: bad, ...report });
            expect(result.success).toBe(false);
            expect(result.findings[0].code).toBe('openfoam.report-export-failed');
        }
        expect(writeEngineeringReport({ projectFile, sweepId: '../escape', ...report }).success).toBe(false);
        expect(fs.existsSync(path.join(directory, 'escape'))).toBe(false);

        const outside = temporaryDirectory();
        const root = projectFile.slice(0, -'.nuke-openfoam'.length) + '.runs';
        const linkedId = '33333333-3333-4333-8333-333333333333';
        fs.symlinkSync(outside, path.join(root, linkedId));
        const linked = writeEngineeringReport({ projectFile, runId: linkedId, ...report });
        expect(linked.success).toBe(false);
        expect(fs.readdirSync(outside)).toEqual([]);

        const sweepLinkedId = '55555555-5555-4555-8555-555555555555';
        fs.mkdirSync(path.join(root, '.sweeps'), { recursive: true });
        fs.symlinkSync(outside, path.join(root, '.sweeps', sweepLinkedId));
        const linkedSweep = writeEngineeringReport({ projectFile, sweepId: sweepLinkedId, ...report });
        expect(linkedSweep.success).toBe(false);
        expect(fs.readdirSync(outside)).toEqual([]);
    });

    it('never overwrites a symlinked report target', () => {
        const directory = temporaryDirectory();
        const projectFile = project(directory);
        const attempt = runAttempt(projectFile);
        const outside = path.join(directory, 'outside.html');
        fs.writeFileSync(outside, 'original');
        fs.symlinkSync(outside, path.join(attempt, OPENFOAM_REPORT_FILES.html));
        const report = artifacts();
        const result = writeEngineeringReport({ projectFile, runId, ...report });
        expect(result.success).toBe(false);
        expect(fs.readFileSync(outside, 'utf8')).toBe('original');
    });

    it('rejects non-self-contained HTML and malformed JSON', () => {
        const directory = temporaryDirectory();
        const projectFile = project(directory);
        runAttempt(projectFile);
        const report = artifacts();
        const scripted = writeEngineeringReport({
            projectFile,
            runId,
            html: '<!doctype html><html><body><script>alert(1)</script></body></html>',
            json: report.json
        });
        expect(scripted.success).toBe(false);
        expect(scripted.findings[0].message).toContain('scripts');
        const external = writeEngineeringReport({
            projectFile,
            runId,
            html: '<!doctype html><html><body><img src="https://example.invalid/x.png"></body></html>',
            json: report.json
        });
        expect(external.success).toBe(false);
        const malformed = writeEngineeringReport({ projectFile, runId, html: report.html, json: '{"version": 1' });
        expect(malformed.success).toBe(false);
        const wrongVersion = writeEngineeringReport({
            projectFile,
            runId,
            html: report.html,
            json: JSON.stringify({ version: 99, title: 'x', exportedAt: '2026-01-01T00:00:00.000Z' })
        });
        expect(wrongVersion.success).toBe(false);
    });

    it('requires exactly one owning attempt or study', () => {
        const directory = temporaryDirectory();
        const projectFile = project(directory);
        runAttempt(projectFile);
        sweepAttempt(projectFile);
        const report = artifacts();
        expect(writeEngineeringReport({ projectFile, ...report }).success).toBe(false);
        expect(writeEngineeringReport({ projectFile, runId, sweepId, ...report }).success).toBe(false);
    });
});
