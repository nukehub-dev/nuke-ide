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
import type { FfnRunField, FfnRunFieldsResult, SavedFfnRun } from '../../common/openfoam-studio-protocol';
import {
    filterSavedRuns,
    normalizeRunName,
    OPENFOAM_RESULTS_VIEWS,
    pinnedRun,
    preferredRun,
    referenceLabel,
    runCanPin,
    runFieldCoverage,
    runOrigin,
    savedRunDescription,
    savedRunLabel
} from './openfoam-results-model';

function attempt(overrides: Partial<SavedFfnRun> = {}): SavedFfnRun {
    return {
        id: 'run-1',
        startedAt: '2026-01-01T00:00:00.000Z',
        status: 'succeeded',
        snapshotFile: '/runs/run-1/input.json',
        caseDirectory: '/runs/run-1/case',
        result: { success: true, logTail: '', artifacts: [], findings: [] },
        ...overrides
    };
}

function field(name: string): FfnRunField {
    return { name, label: name, unit: '', association: 'cell', dimensions: [0, 0, 0, 1, 0, 0, 0], components: 1 };
}

it('combines solver, outcome, and origin filters with the remote host search', () => {
    const remote = attempt({ id: 'remote', solver: 'icoFoam', status: 'failed', remote: { host: 'compute-a', mode: 'ssh' } });
    const local = attempt({ id: 'local', solver: 'icoFoam', status: 'failed', notes: 'compute-a' });
    const other = attempt({ id: 'other', solver: 'chtMultiRegionFoam', remote: { host: 'compute-a', mode: 'slurm' } });
    expect(filterSavedRuns([remote, local, other], 'compute-a', { origin: 'remote', status: 'failed', solver: 'icoFoam' })).toEqual([
        remote
    ]);
});

describe('Results views', () => {
    it('lists the three sub-views in workflow order with one icon each', () => {
        expect(OPENFOAM_RESULTS_VIEWS.map(({ id, label }) => [id, label])).toEqual([
            ['overview', 'Overview'],
            ['fields', 'Fields'],
            ['sampling', 'Sampling']
        ]);
        expect(new Set(OPENFOAM_RESULTS_VIEWS.map((view) => view.icon)).size).toBe(3);
        expect(OPENFOAM_RESULTS_VIEWS.every((view) => view.icon.length > 0)).toBe(true);
    });
});

describe('saved-run labels', () => {
    it('uses the user-assigned name as the primary label', () => {
        expect(savedRunLabel(attempt({ displayName: '  Baseline  ' }))).toBe('Baseline');
    });

    it('falls back to the locale timestamp and status without showing the raw id', () => {
        const run = attempt({ id: '1f0b6a5c-1111-4222-8333-444455556666', status: 'failed' });
        const label = savedRunLabel(run);
        expect(label).toBe(`${new Date(run.startedAt).toLocaleString()} · Failed`);
        expect(label).not.toContain(run.id);
    });

    it('keeps an invalid timestamp label readable', () => {
        expect(savedRunLabel(attempt({ startedAt: 'not-a-date' }))).toBe('Saved run · Succeeded');
    });

    it('describes status, solver, and origin for option rows', () => {
        expect(savedRunDescription(attempt({ solver: 'icoFoam' }))).toBe('Succeeded · icoFoam · Local');
        expect(
            savedRunDescription(attempt({ status: 'failed', solver: 'buoyantPimpleFoam', remote: { host: 'cluster', mode: 'ssh' } }))
        ).toBe('Failed · buoyantPimpleFoam · Remote · cluster');
        expect(savedRunDescription(attempt({ solver: undefined, templateId: undefined }))).toBe('Succeeded · OpenFOAM · Local');
    });
});

describe('runOrigin', () => {
    it('distinguishes local attempts from remote hosts', () => {
        expect(runOrigin(attempt())).toEqual({ kind: 'local', label: 'Local' });
        expect(runOrigin(attempt({ remote: { host: 'nucleus@cluster', mode: 'slurm' } }))).toEqual({
            kind: 'remote',
            label: 'Remote · nucleus@cluster'
        });
        expect(runOrigin(attempt({ remote: { host: '   ', mode: 'ssh' } }))).toEqual({ kind: 'remote', label: 'Remote' });
    });
});

describe('runFieldCoverage', () => {
    it('keeps OFFBEAT inventories in hours', () => {
        expect(
            runFieldCoverage({
                success: true,
                timeUnit: 'h',
                findings: [],
                regions: [{ id: 'default', label: 'Rod', times: [{ id: '1e0', value: 1, fields: [field('T')] }] }]
            })
        ).toMatchObject({ timeUnit: 'h', firstWrite: '1e0', lastWrite: '1e0' });
    });
    it('returns zeros when the inventory is absent or failed', () => {
        expect(runFieldCoverage()).toEqual({ regions: 0, writes: 0, fields: 0, timeUnit: 's' });
        expect(runFieldCoverage({ success: false, regions: [], findings: [] })).toEqual({
            regions: 0,
            writes: 0,
            fields: 0,
            timeUnit: 's'
        });
    });

    it('counts distinct regions, writes, and field identities while preserving time ids', () => {
        const inventory: FfnRunFieldsResult = {
            success: true,
            findings: [],
            regions: [
                {
                    id: 'fluid',
                    label: 'Fluid',
                    times: [
                        { id: '0.05', value: 0.05, fields: [field('T'), field('U')] },
                        { id: '1.5', value: 1.5, fields: [field('T'), field('p')] }
                    ]
                },
                {
                    id: 'solid',
                    label: 'Solid',
                    times: [
                        { id: '0.05', value: 0.05, fields: [field('T')] },
                        { id: '2', value: 2, fields: [field('T')] }
                    ]
                }
            ]
        };
        expect(runFieldCoverage(inventory)).toEqual({
            regions: 2,
            writes: 3,
            fields: 3,
            timeUnit: 's',
            firstWrite: '0.05',
            lastWrite: '2'
        });
    });

    it('orders writes by their time value, not by their string id', () => {
        const inventory: FfnRunFieldsResult = {
            success: true,
            findings: [],
            regions: [
                {
                    id: 'default',
                    label: 'Default',
                    times: [
                        { id: '10', value: 10, fields: [field('T')] },
                        { id: '2', value: 2, fields: [field('T')] }
                    ]
                }
            ]
        };
        expect(runFieldCoverage(inventory)).toMatchObject({ firstWrite: '2', lastWrite: '10' });
    });
});

describe('runCanPin and pinnedRun', () => {
    it('rejects external and id-less attempts', () => {
        expect(runCanPin(attempt())).toBe(true);
        expect(runCanPin(attempt({ templateId: 'external' }))).toBe(false);
        expect(runCanPin(attempt({ id: '   ' }))).toBe(false);
    });

    it('filters attempts by name, status, solver, and template', () => {
        const runs = [
            attempt({ id: 'a', displayName: 'Insulated channel', status: 'succeeded', solver: 'icoFoam' }),
            attempt({ id: 'b', displayName: 'Heated channel', status: 'failed', solver: 'buoyantPimpleFoam' }),
            attempt({ id: 'c', templateId: '2d-fftf', status: 'succeeded' })
        ];
        expect(filterSavedRuns(runs, 'insulated').map(({ id }) => id)).toEqual(['a']);
        expect(filterSavedRuns(runs, 'FAILED').map(({ id }) => id)).toEqual(['b']);
        expect(filterSavedRuns(runs, 'buoyant').map(({ id }) => id)).toEqual(['b']);
        expect(filterSavedRuns(runs, '2d-fftf').map(({ id }) => id)).toEqual(['c']);
        expect(filterSavedRuns(runs, '')).toHaveLength(3);
        expect(filterSavedRuns(runs, 'missing')).toEqual([]);
    });

    it('resolves a pin from the current inventory', () => {
        const runs = [attempt({ id: 'a' }), attempt({ id: 'b' })];
        expect(pinnedRun(runs, 'b')?.id).toBe('b');
        expect(pinnedRun(runs, 'missing')).toBeUndefined();
        expect(pinnedRun(runs)).toBeUndefined();
        expect(pinnedRun([attempt({ id: 'external', templateId: 'external' })], 'external')).toBeUndefined();
    });
});

describe('preferredRun', () => {
    const runs = [
        attempt({ id: 'remote-newest', startedAt: '2026-01-04T00:00:00.000Z', remote: { host: 'cluster', mode: 'ssh' } }),
        attempt({ id: 'completed', startedAt: '2026-01-03T00:00:00.000Z' }),
        attempt({ id: 'pinned', startedAt: '2026-01-02T00:00:00.000Z', result: undefined }),
        attempt({ id: 'oldest', startedAt: '2026-01-01T00:00:00.000Z', result: undefined })
    ];

    it('keeps a still-existing current selection', () => {
        expect(preferredRun(runs, 'pinned', 'oldest')?.id).toBe('oldest');
    });

    it('falls back to the pinned reference', () => {
        expect(preferredRun(runs, 'pinned', 'missing')?.id).toBe('pinned');
    });

    it('selects the newest completed local attempt before a newer remote attempt', () => {
        expect(preferredRun(runs, undefined, undefined)?.id).toBe('completed');
    });

    it('falls back to the newest attempt when nothing is completed locally', () => {
        const unfinished = [
            attempt({ id: 'remote', startedAt: '2026-01-02T00:00:00.000Z', remote: { host: 'cluster', mode: 'ssh' } }),
            attempt({ id: 'local', startedAt: '2026-01-01T00:00:00.000Z', result: undefined })
        ];
        expect(preferredRun(unfinished, undefined, undefined)?.id).toBe('remote');
        expect(preferredRun([], undefined, undefined)).toBeUndefined();
    });
});

describe('normalizeRunName', () => {
    it('accepts trimmed 1-80 character names and the empty clear value', () => {
        expect(normalizeRunName('  Baseline  ')).toBe('Baseline');
        expect(normalizeRunName('')).toBe('');
        expect(normalizeRunName('   ')).toBe('');
        expect(normalizeRunName('a'.repeat(80))).toHaveLength(80);
    });

    it('rejects overlong names and control characters', () => {
        expect(normalizeRunName('a'.repeat(81))).toBeUndefined();
        expect(normalizeRunName('bad\u0001name')).toBeUndefined();
        expect(normalizeRunName('bad\u007fname')).toBeUndefined();
    });
});

describe('referenceLabel', () => {
    it('marks the current run and names a distinct reference', () => {
        const current = attempt({ id: 'current', displayName: 'Current case' });
        const reference = attempt({ id: 'reference', displayName: 'Pinned case' });
        expect(referenceLabel(current, undefined)).toBe('Current run');
        expect(referenceLabel(current, current)).toBe('Current run');
        expect(referenceLabel(current, reference)).toBe('Reference · Pinned case');
        expect(referenceLabel(undefined, reference)).toBe('Reference · Pinned case');
        expect(referenceLabel(undefined, undefined)).toBe('Current run');
    });
});
