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
import type { OpenFOAMHistoryReadResult } from '../common/openfoam-history';
import { readRunHistory } from './openfoam-run-history-store';

const temporary: string[] = [];

afterEach(() => {
    for (const directory of temporary.splice(0)) {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

interface Workspace {
    project: string;
    runs: string;
}

function workspace(): Workspace {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-history-'));
    temporary.push(root);
    const project = path.join(root, 'channel.nuke-openfoam');
    fs.writeFileSync(project, JSON.stringify({ version: '0.1.0', state: { kind: 'custom', metadata: { name: 'channel' } } }));
    return { project, runs: path.join(root, 'channel.runs') };
}

function attempt(
    space: Workspace,
    id: string,
    record: Record<string, unknown>,
    logName: string,
    log: string,
    options: { state?: Record<string, unknown>; logAtRoot?: boolean } = {}
): string {
    const directory = path.join(space.runs, id);
    fs.mkdirSync(path.join(directory, 'case'), { recursive: true });
    fs.writeFileSync(
        path.join(directory, 'run.json'),
        JSON.stringify({ version: 1, ownerPid: process.pid, startedAt: new Date().toISOString(), ...record })
    );
    fs.writeFileSync(
        path.join(directory, 'input.json'),
        JSON.stringify({ version: '0.1.0', state: options.state ?? { kind: 'custom', solver: 'icoFoam', metadata: { name: 'channel' } } })
    );
    fs.writeFileSync(path.join(directory, options.logAtRoot ? logName : path.join('case', logName)), log);
    return directory;
}

const LOG = [
    'Time = 0.1',
    'Courant Number mean: 0.001 max: 0.02',
    'smoothSolver:  Solving for Ux, Initial residual = 0.1, Final residual = 1e-05, No Iterations 2',
    'smoothSolver:  Solving for Uy, Initial residual = 0.2, Final residual = 2e-05, No Iterations 2',
    'GAMG:  Solving for p, Initial residual = 0.3, Final residual = 3e-05, No Iterations 3',
    'Time = 0.2',
    'smoothSolver:  Solving for Ux, Initial residual = 0.05, Final residual = 5e-06, No Iterations 2',
    'smoothSolver:  Solving for Uy, Initial residual = 0.06, Final residual = 6e-06, No Iterations 2',
    'GAMG:  Solving for p, Initial residual = 0.07, Final residual = 7e-06, No Iterations 2',
    ''
].join('\n');

function readAll(
    space: Workspace,
    runId: string,
    overrides: Parameters<typeof readRunHistory>[1] = {},
    maxPages = 200
): OpenFOAMHistoryReadResult[] {
    const pages: OpenFOAMHistoryReadResult[] = [];
    let offset = 0;
    let context: OpenFOAMHistoryReadResult['context'] | undefined;
    for (let index = 0; index < maxPages; index++) {
        const page = readRunHistory(
            { projectFile: space.project, runId, offset, ...(context === undefined ? {} : { context }) },
            overrides
        );
        pages.push(page);
        if (!page.success || page.done) {
            break;
        }
        if (page.nextOffset === offset && index > 0) {
            pages.push(
                readRunHistory(
                    { projectFile: space.project, runId, offset, context: page.context },
                    { ...overrides, totalBytes: Math.max(1, page.nextOffset) }
                )
            );
            break;
        }
        offset = page.nextOffset;
        context = page.context;
    }
    return pages;
}

function mergedSeries(pages: OpenFOAMHistoryReadResult[]): Map<string, number[]> {
    const series = new Map<string, number[]>();
    for (const page of pages) {
        for (const entry of page.series) {
            const key = `${entry.series.quantity}/${entry.series.basis}`;
            const values = series.get(key) ?? [];
            for (const sample of entry.samples) {
                const position = sample.step;
                values[position] = sample.value;
            }
            series.set(key, values);
        }
    }
    return series;
}

describe('readRunHistory', () => {
    it('reads a custom icoFoam attempt log', () => {
        const space = workspace();
        attempt(space, 'run-1', { status: 'succeeded', templateId: 'custom', solver: 'icoFoam' }, 'log.icoFoam', LOG);
        const result = readRunHistory({ projectFile: space.project, runId: 'run-1' });
        expect(result.success).toBe(true);
        expect(result.logName).toBe('case/log.icoFoam');
        expect(result.timeUnit).toBe('s');
        expect(result.done).toBe(true);
        expect(result.coverage.state).toBe('complete');
        expect(result.coverage.bytesTotal).toBe(Buffer.byteLength(LOG));
        const values = mergedSeries([result]);
        expect(values.get('Ux/first-per-step')).toEqual([0.1, 0.05]);
        expect(values.get('Ux/final-per-step')).toEqual([1e-5, 5e-6]);
        expect(values.get('Courant max/final-per-step')).toEqual([0.02]);
        expect(result.context.lines).toBe(9);
    });

    it('resolves buoyantPimpleFoam, chtMultiRegionFoam, and OFFBEAT log names', () => {
        const space = workspace();
        attempt(space, 'buoyant', { status: 'succeeded', templateId: 'custom', solver: 'buoyantPimpleFoam' }, 'log.buoyantPimpleFoam', LOG);
        attempt(space, 'cht', { status: 'succeeded', templateId: 'custom', solver: 'chtMultiRegionFoam' }, 'log.chtMultiRegionFoam', LOG);
        attempt(
            space,
            'offbeat',
            { status: 'succeeded', templateId: 'generic-pwr', solver: 'OFFBEAT' },
            'log.offbeat',
            ['Time = 1', 'smoothSolver:  Solving for Ux, Initial residual = 0.1, Final residual = 1e-05, No Iterations 2', ''].join('\n')
        );
        expect(readRunHistory({ projectFile: space.project, runId: 'buoyant' }).logName).toBe('case/log.buoyantPimpleFoam');
        expect(readRunHistory({ projectFile: space.project, runId: 'cht' }).logName).toBe('case/log.chtMultiRegionFoam');
        const offbeat = readRunHistory({ projectFile: space.project, runId: 'offbeat' });
        expect(offbeat.logName).toBe('case/log.offbeat');
        expect(offbeat.timeUnit).toBe('h');
        expect(offbeat.series[0].series.timeUnit).toBe('h');
        expect(offbeat.series[0].samples[0].timeUnit).toBe('h');
    });

    it('reads older attempts without solver metadata and finds a root-level log', () => {
        const space = workspace();
        attempt(
            space,
            'older',
            { status: 'succeeded' },
            'log.GeN-Foam',
            ['Time = 1', 'DILUPBiCGStab:  Solving for Ux, Initial residual = 0.1, Final residual = 1e-05, No Iterations 2', ''].join('\n'),
            { state: { templateId: 'generic-pwr', solver: 'OFFBEAT' }, logAtRoot: true }
        );
        const result = readRunHistory({ projectFile: space.project, runId: 'older' });
        expect(result.success).toBe(true);
        expect(result.logName).toBe('log.GeN-Foam');
        expect(result.timeUnit).toBe('h');
        expect(result.series[0].series.quantity).toBe('Ux');
    });

    it('keeps reading a log when run.json is corrupt', () => {
        const space = workspace();
        const directory = attempt(space, 'corrupt', { status: 'succeeded' }, 'log.icoFoam', LOG);
        fs.writeFileSync(path.join(directory, 'run.json'), '{ not json');
        const result = readRunHistory({ projectFile: space.project, runId: 'corrupt' });
        expect(result.success).toBe(true);
        expect(result.logName).toBe('case/log.icoFoam');
        expect(result.findings.some((entry) => entry.code === 'openfoam.run-history-record')).toBe(true);
    });

    it('reports a missing log without throwing', () => {
        const space = workspace();
        const directory = attempt(space, 'missing', { status: 'succeeded', templateId: 'custom', solver: 'icoFoam' }, 'log.icoFoam', LOG);
        fs.rmSync(path.join(directory, 'case', 'log.icoFoam'));
        const result = readRunHistory({ projectFile: space.project, runId: 'missing' });
        expect(result.success).toBe(false);
        expect(result.findings.some((entry) => entry.code === 'openfoam.run-history-log-missing')).toBe(true);
        expect(result.coverage.reason).toBe('log-missing');
        expect(result.done).toBe(true);
    });

    it('rejects an escaping log symlink', () => {
        const space = workspace();
        const directory = attempt(space, 'escape', { status: 'succeeded', templateId: 'custom', solver: 'icoFoam' }, 'log.icoFoam', LOG);
        const outside = path.join(space.runs, '..', 'secret.log');
        fs.writeFileSync(outside, LOG);
        fs.rmSync(path.join(directory, 'case', 'log.icoFoam'));
        fs.symlinkSync(outside, path.join(directory, 'case', 'log.icoFoam'));
        const result = readRunHistory({ projectFile: space.project, runId: 'escape' });
        expect(result.success).toBe(false);
        expect(result.findings.some((entry) => entry.code === 'openfoam.run-history-log-escape')).toBe(true);
    });

    it('pages a long log with bounded byte and line counts', () => {
        const space = workspace();
        const log = Array.from({ length: 30 }, (_, index) => [
            `Time = ${index + 1}`,
            `smoothSolver:  Solving for Ux, Initial residual = ${1 / (index + 2)}, Final residual = 1e-06, No Iterations 2`,
            `GAMG:  Solving for p, Initial residual = ${1 / (index + 3)}, Final residual = 1e-07, No Iterations 2`
        ])
            .flat()
            .concat([''])
            .join('\n');
        attempt(space, 'long', { status: 'succeeded', templateId: 'custom', solver: 'icoFoam' }, 'log.icoFoam', log);
        const pages = readAll(space, 'long', { pageBytes: 512, pageLines: 10, lineBytes: 512 });
        expect(pages.length).toBeGreaterThan(3);
        let previous = 0;
        for (const page of pages.slice(0, -1)) {
            expect(page.success).toBe(true);
            expect(page.done).toBe(false);
            expect(page.coverage.reason).toBe('more-available');
            expect(page.nextOffset - previous).toBeLessThanOrEqual(1024);
            previous = page.nextOffset;
        }
        const last = pages[pages.length - 1];
        expect(last.success).toBe(true);
        expect(last.done).toBe(true);
        expect(last.coverage.state).toBe('complete');
        const values = mergedSeries(pages);
        expect(values.get('Ux/first-per-step')?.filter((value) => value !== undefined)).toHaveLength(30);
    });

    it('parses a complete final line without a newline', () => {
        const space = workspace();
        const log = 'Time = 0.1\nsmoothSolver:  Solving for Ux, Initial residual = 0.1, Final residual = 1e-05, No Iterations 2';
        attempt(space, 'nonewline', { status: 'succeeded', templateId: 'custom', solver: 'icoFoam' }, 'log.icoFoam', log);
        const result = readRunHistory({ projectFile: space.project, runId: 'nonewline' });
        expect(result.success).toBe(true);
        expect(result.done).toBe(true);
        const ux = result.series.find((entry) => entry.series.quantity === 'Ux' && entry.series.basis === 'first-per-step');
        expect(ux?.samples[0].value).toBeCloseTo(0.1);
        expect(result.coverage.state).toBe('complete');
    });

    it('continues a wrapped line across a page boundary', () => {
        const space = workspace();
        const log = [
            'Time = 0.1',
            'smoothSolver:  Solving for Ux, Initial residual = 0.123456, Final residual = 1e-05, No Iterations 2',
            ''
        ].join('\n');
        attempt(space, 'wrapped', { status: 'succeeded', templateId: 'custom', solver: 'icoFoam' }, 'log.icoFoam', log);
        const pages = readAll(space, 'wrapped', { pageBytes: 8, pageLines: 10 });
        expect(pages.length).toBeGreaterThan(1);
        expect(pages[pages.length - 1].done).toBe(true);
        expect(pages[pages.length - 1].context.pending).toBeUndefined();
        expect(mergedSeries(pages).get('Ux/first-per-step')?.[0]).toBeCloseTo(0.123456);
    });

    it('reports an incomplete final residual line', () => {
        const space = workspace();
        const log = 'Time = 0.1\nsmoothSolver:  Solving for Ux, Initial residual =';
        attempt(space, 'truncated', { status: 'succeeded', templateId: 'custom', solver: 'icoFoam' }, 'log.icoFoam', log);
        const result = readRunHistory({ projectFile: space.project, runId: 'truncated' });
        expect(result.success).toBe(true);
        expect(result.done).toBe(true);
        expect(result.coverage.state).toBe('incomplete');
        expect(result.coverage.reason).toBe('partial-line');
        expect(result.context.pending).toBeDefined();
    });

    it('waits for the newline of a running log before consuming the line', () => {
        const space = workspace();
        const first = 'Time = 1\nsmoothSolver:  Solving for Ux, Initial residual = 0.1, Final residual = 1e-05, No Iter';
        const directory = attempt(space, 'partial', { status: 'running', templateId: 'custom', solver: 'icoFoam' }, 'log.icoFoam', first);
        const page = readRunHistory({ projectFile: space.project, runId: 'partial' });
        expect(page.success).toBe(true);
        expect(page.done).toBe(false);
        expect(page.coverage.reason).toBe('partial-line');
        expect(page.context.timeLabel).toBe('1');
        expect(page.series.some((entry) => entry.series.quantity === 'Ux')).toBe(false);
        fs.appendFileSync(path.join(directory, 'case', 'log.icoFoam'), 'ations 2\n');
        const resumed = readRunHistory({
            projectFile: space.project,
            runId: 'partial',
            offset: page.nextOffset,
            context: page.context
        });
        expect(resumed.success).toBe(true);
        expect(resumed.done).toBe(true);
        expect(resumed.context.pending).toBeUndefined();
        expect(
            resumed.series.find((entry) => entry.series.quantity === 'Ux' && entry.series.basis === 'first-per-step')?.samples[0].value
        ).toBeCloseTo(0.1);
    });

    it('keeps a running log growing after a complete page', () => {
        const space = workspace();
        attempt(space, 'growing', { status: 'running', templateId: 'custom', solver: 'icoFoam' }, 'log.icoFoam', LOG);
        const result = readRunHistory({ projectFile: space.project, runId: 'growing' });
        expect(result.success).toBe(true);
        expect(result.done).toBe(true);
        expect(result.coverage.growing).toBe(true);
        expect(result.coverage.state).toBe('incomplete');
        expect(result.coverage.reason).toBe('partial-line');
    });

    it('treats a dead owner of a stale running record as terminal', () => {
        const space = workspace();
        attempt(space, 'stale', { status: 'running', ownerPid: 999_999_999, templateId: 'custom', solver: 'icoFoam' }, 'log.icoFoam', LOG);
        const result = readRunHistory({ projectFile: space.project, runId: 'stale' });
        expect(result.success).toBe(true);
        expect(result.done).toBe(true);
        expect(result.coverage.growing).toBeUndefined();
        expect(result.coverage.state).toBe('complete');
    });

    it('stops at the configured total byte limit', () => {
        const space = workspace();
        const log = Array.from(
            { length: 20 },
            (_, index) =>
                `Time = ${index + 1}\nsmoothSolver:  Solving for Ux, Initial residual = 0.1, Final residual = 1e-05, No Iterations 2`
        )
            .concat([''])
            .join('\n');
        attempt(space, 'limit', { status: 'succeeded', templateId: 'custom', solver: 'icoFoam' }, 'log.icoFoam', log);
        const first = readRunHistory(
            { projectFile: space.project, runId: 'limit' },
            { pageBytes: 64, pageLines: 100, lineBytes: 512, totalBytes: 128 }
        );
        expect(first.done).toBe(false);
        const second = readRunHistory(
            { projectFile: space.project, runId: 'limit', offset: first.nextOffset, context: first.context },
            { pageBytes: 64, pageLines: 100, lineBytes: 512, totalBytes: 128 }
        );
        expect(second.coverage.reason).toBe('byte-limit');
        const third = readRunHistory(
            { projectFile: space.project, runId: 'limit', offset: second.nextOffset, context: second.context },
            { pageBytes: 64, pageLines: 100, lineBytes: 512, totalBytes: 128 }
        );
        expect(third.done).toBe(true);
        expect(third.coverage.reason).toBe('byte-limit');
        expect(third.success).toBe(true);
    });

    it('reads a generated larger log without retaining it', () => {
        const space = workspace();
        const steps = 500;
        const log = Array.from({ length: steps }, (_, index) => [
            `Time = ${(index + 1) / 1000}`,
            `Courant Number mean: 0.0001 max: ${0.01 + index / 100000}`,
            `smoothSolver:  Solving for Ux, Initial residual = ${0.5 ** (index % 40)}, Final residual = 1e-08, No Iterations 2`
        ])
            .flat()
            .concat([''])
            .join('\n');
        attempt(space, 'large', { status: 'succeeded', templateId: 'custom', solver: 'icoFoam' }, 'log.icoFoam', log);
        const pages = readAll(space, 'large', { pageBytes: 4096, pageLines: 500, lineBytes: 4096, totalBytes: 8 * 1024 * 1024 });
        expect(pages.length).toBeGreaterThan(10);
        let previous = 0;
        for (const page of pages) {
            expect(page.success).toBe(true);
            expect(page.nextOffset - previous).toBeLessThanOrEqual(8192);
            previous = page.nextOffset;
        }
        expect(pages[pages.length - 1].done).toBe(true);
        expect(pages[pages.length - 1].context.lines).toBeGreaterThan(steps);
    });

    it('reads the committed docs monitor fixture with residual and Courant rows', () => {
        const projectFile = path.resolve('tests/ui/fixtures/openfoam-monitor.nuke-openfoam');
        const result = readRunHistory({ projectFile, runId: 'icoFoam-channel' });
        expect(result.success).toBe(true);
        expect(result.done).toBe(true);
        expect(result.logName).toBe('case/log.icoFoam');
        const residual = result.series.find(
            ({ series }) => series.kind === 'residual' && series.quantity === 'Ux' && series.basis === 'first-per-step'
        );
        const courant = result.series.find(({ series }) => series.kind === 'courant' && series.quantity === 'Courant max');
        expect(residual?.samples.length).toBeGreaterThanOrEqual(11);
        expect(residual?.samples.at(-1)?.time).toBe('1');
        expect(courant?.samples.at(-1)?.value).toBeCloseTo(0.262);
    });
});
