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
import { resolveSweepTimeoutSeconds, sweepTimeoutFindings } from '../common/openfoam-sweep';
import {
    createSweep,
    listSweeps,
    prepareSweepAttempt,
    resolveSweepVariantTimeoutSeconds,
    sweepReportDirectory
} from './openfoam-sweep-store';

const emptyRuns = () => ({ success: true, runs: [], findings: [] });

const temporaryDirectories: string[] = [];

afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

function customChannel(): Record<string, unknown> {
    const now = '2026-01-01T00:00:00.000Z';
    return {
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
    };
}

function savedProject(): { projectFile: string; directory: string } {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-openfoam-sweep-store-'));
    temporaryDirectories.push(directory);
    const projectFile = path.join(directory, 'channel.nuke-openfoam');
    fs.writeFileSync(projectFile, JSON.stringify({ version: '0.1.0', state: customChannel() }, undefined, 2));
    return { projectFile, directory };
}

describe('sweepReportDirectory', () => {
    it('resolves a saved sweep plan owned by the project', () => {
        const { projectFile, directory } = savedProject();
        const created = createSweep({ projectFile, parameter: 'meshRefinement', values: [1, 2, 4] });
        expect(created.success).toBe(true);
        expect(created.sweep?.baseCells).toBe(250);
        const id = created.sweep!.id;
        expect(sweepReportDirectory(projectFile, id)).toBe(path.join(fs.realpathSync(directory), 'channel.runs', '.sweeps', id));
    });

    it('validates a present timeout as a whole number within one week', () => {
        expect(sweepTimeoutFindings(undefined)).toEqual([]);
        expect(sweepTimeoutFindings(1)).toEqual([]);
        expect(sweepTimeoutFindings(604800)).toEqual([]);
        for (const invalid of [0, -1, 1.5, 604801, Number.NaN, '60']) {
            expect(sweepTimeoutFindings(invalid)).toHaveLength(1);
            expect(sweepTimeoutFindings(invalid)[0]).toMatchObject({ severity: 'error', code: 'openfoam.sweep-timeout-invalid' });
        }
        // Resolution mirrors the backend run-timeout resolver for stored values.
        expect(resolveSweepTimeoutSeconds(undefined)).toBe(3600);
        expect(resolveSweepTimeoutSeconds(7200.9)).toBe(7200);
        expect(resolveSweepTimeoutSeconds(604801)).toBe(604800);
        expect(resolveSweepTimeoutSeconds(0)).toBe(3600);
        expect(resolveSweepTimeoutSeconds('60')).toBe(3600);

        const { projectFile } = savedProject();
        for (const timeoutSeconds of [0, 1.5, 604801]) {
            const rejected = createSweep({ projectFile, parameter: 'meshRefinement', values: [1, 2], timeoutSeconds });
            expect(rejected.success).toBe(false);
            expect(rejected.findings).toContainEqual(
                expect.objectContaining({ severity: 'error', code: 'openfoam.sweep-timeout-invalid' })
            );
        }
        expect(listSweeps(projectFile, emptyRuns).sweeps).toEqual([]);
    });

    it('freezes the timeout into the plan and reads it back', () => {
        const { projectFile, directory } = savedProject();
        const created = createSweep({ projectFile, parameter: 'meshRefinement', values: [1, 2, 4], timeoutSeconds: 7200 });
        expect(created.success).toBe(true);
        expect(created.sweep?.timeoutSeconds).toBe(7200);
        const id = created.sweep!.id;
        const plan = JSON.parse(fs.readFileSync(path.join(directory, 'channel.runs', '.sweeps', id, 'plan.json'), 'utf8'));
        expect(plan.timeoutSeconds).toBe(7200);
        expect(listSweeps(projectFile, emptyRuns).sweeps[0]?.timeoutSeconds).toBe(7200);
        expect(resolveSweepVariantTimeoutSeconds(projectFile, id)).toBe(7200);
        expect(resolveSweepVariantTimeoutSeconds(projectFile, id, 60)).toBe(60);
        expect(() => resolveSweepVariantTimeoutSeconds(projectFile, id, 0)).toThrow('whole-number');
        expect(() => prepareSweepAttempt({ projectFile, sweepId: id, index: 1, timeoutSeconds: 0 }, 'job-1', emptyRuns)).toThrow(
            'whole-number'
        );
    });

    it('defaults a sweep created without a timeout to one hour', () => {
        const { projectFile } = savedProject();
        const created = createSweep({ projectFile, parameter: 'meshRefinement', values: [1, 2] });
        expect(created.sweep?.timeoutSeconds).toBe(3600);
    });

    it('reads a legacy plan without the field as the one-hour default', () => {
        const { projectFile, directory } = savedProject();
        const created = createSweep({ projectFile, parameter: 'meshRefinement', values: [1, 2], timeoutSeconds: 7200 });
        const id = created.sweep!.id;
        const planFile = path.join(directory, 'channel.runs', '.sweeps', id, 'plan.json');
        const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
        delete plan.timeoutSeconds;
        fs.writeFileSync(planFile, JSON.stringify(plan));
        expect(listSweeps(projectFile, emptyRuns).sweeps[0]?.timeoutSeconds).toBe(3600);
        expect(resolveSweepVariantTimeoutSeconds(projectFile, id)).toBe(3600);
    });

    it('rejects traversal, unknown IDs, and invalid plans', () => {
        const { projectFile, directory } = savedProject();
        const created = createSweep({ projectFile, parameter: 'meshRefinement', values: [1, 2, 4] });
        const id = created.sweep!.id;
        expect(() => sweepReportDirectory(projectFile, '../escape')).toThrow('Invalid sweep ID');
        expect(() => sweepReportDirectory(projectFile, '44444444-4444-4444-8444-444444444444')).toThrow();
        fs.writeFileSync(path.join(directory, 'channel.runs', '.sweeps', id, 'plan.json'), JSON.stringify({ version: 2 }));
        expect(() => sweepReportDirectory(projectFile, id)).toThrow('unsupported version');
    });
});
