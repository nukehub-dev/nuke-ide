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
import {
    nextRemoteDownload,
    remoteDownloadRows,
    remoteDownloadSummary,
    remoteRangeSelection,
    remoteTimeLabel
} from './openfoam-remote-download-model';

const TIMES = [
    { id: '2', value: 2 },
    { id: '0.5', value: 0.5 },
    { id: '10', value: 10 },
    { id: '1', value: 1 }
];

describe('remoteDownloadRows', () => {
    it('keeps exact time ids in numeric ascending order', () => {
        expect(remoteDownloadRows(TIMES, [], new Set(), {}).map((row) => row.timeId)).toEqual(['0.5', '1', '2', '10']);
    });

    it('marks local ids local and excludes them from transfer selection', () => {
        const rows = remoteDownloadRows(TIMES, ['1'], new Set(['1', '2']), { '2': { state: 'queued' } });
        expect(rows.map(({ timeId, status }) => ({ timeId, status }))).toEqual([
            { timeId: '0.5', status: 'remote' },
            { timeId: '1', status: 'local' },
            { timeId: '2', status: 'queued' },
            { timeId: '10', status: 'remote' }
        ]);
    });

    it('keeps unselected remote ids remote and selected ids queued by default', () => {
        const rows = remoteDownloadRows(TIMES, [], new Set(['2']), {});
        expect(rows.find((row) => row.timeId === '2')?.status).toBe('queued');
        expect(rows.find((row) => row.timeId === '10')?.status).toBe('remote');
        expect(rows.find((row) => row.timeId === '0.5')?.status).toBe('remote');
    });

    it('preserves downloading and failed states with the failure message', () => {
        const rows = remoteDownloadRows(TIMES, [], new Set(['0.5', '2']), {
            '0.5': { state: 'downloading' },
            '2': { state: 'failed', message: 'Required restart fields are missing.' }
        });
        expect(rows.find((row) => row.timeId === '0.5')).toMatchObject({ status: 'downloading' });
        expect(rows.find((row) => row.timeId === '2')).toMatchObject({
            status: 'failed',
            message: 'Required restart fields are missing.'
        });
    });

    it('ignores statuses for unselected remote ids', () => {
        const rows = remoteDownloadRows(TIMES, [], new Set(), { '2': { state: 'failed', message: 'Old failure.' } });
        expect(rows.find((row) => row.timeId === '2')).toEqual({ timeId: '2', value: 2, status: 'remote' });
    });
});

describe('remoteRangeSelection', () => {
    it('selects both endpoints and every existing time between them', () => {
        expect(remoteRangeSelection(TIMES, '1', '10')).toEqual(['1', '2', '10']);
    });

    it('orders the result numerically and swaps reversed endpoints', () => {
        expect(remoteRangeSelection(TIMES, '10', '0.5')).toEqual(['0.5', '1', '2', '10']);
    });

    it('selects one time when both endpoints match', () => {
        expect(remoteRangeSelection(TIMES, '2', '2')).toEqual(['2']);
    });

    it('returns no ids for missing, empty, or non-finite endpoints', () => {
        expect(remoteRangeSelection(TIMES, '3', '10')).toEqual([]);
        expect(remoteRangeSelection(TIMES, '', '10')).toEqual([]);
        expect(remoteRangeSelection([{ id: 'x', value: Number.NaN }], 'x', 'x')).toEqual([]);
    });

    it('only returns ids that exist in the time list', () => {
        expect(
            remoteRangeSelection(
                [
                    { id: '1', value: 1 },
                    { id: '10', value: 10 }
                ],
                '1',
                '10'
            )
        ).toEqual(['1', '10']);
    });
});

describe('nextRemoteDownload', () => {
    it('returns the earliest selected queued or failed row', () => {
        const rows = remoteDownloadRows(TIMES, [], new Set(['2', '10']), {
            '2': { state: 'queued' },
            '10': { state: 'queued' }
        });
        expect(nextRemoteDownload(rows, new Set(['2', '10']))?.timeId).toBe('2');
    });

    it('retries a failed row before later queued rows', () => {
        const rows = remoteDownloadRows(TIMES, ['0.5'], new Set(['0.5', '1', '2']), {
            '1': { state: 'failed', message: 'Network dropped.' },
            '2': { state: 'queued' }
        });
        const next = nextRemoteDownload(rows, new Set(['0.5', '1', '2']));
        expect(next).toMatchObject({ timeId: '1', status: 'failed', message: 'Network dropped.' });
    });

    it('never returns local or downloading rows', () => {
        const rows = remoteDownloadRows(TIMES, ['0.5'], new Set(['0.5', '1', '2']), {
            '1': { state: 'downloading' },
            '2': { state: 'queued' }
        });
        expect(nextRemoteDownload(rows, new Set(['0.5', '1', '2']))?.timeId).toBe('2');
    });

    it('stops scheduling after the selection is cleared', () => {
        const rows = remoteDownloadRows(TIMES, [], new Set(['1', '2']), {
            '1': { state: 'failed', message: 'Stopped.' },
            '2': { state: 'queued' }
        });
        expect(nextRemoteDownload(rows, new Set())).toBeUndefined();
    });

    it('returns undefined when the selection only contains local writes', () => {
        const rows = remoteDownloadRows(TIMES, ['1', '2'], new Set(['1', '2']), {});
        expect(nextRemoteDownload(rows, new Set(['1', '2']))).toBeUndefined();
    });
});

describe('remoteDownloadSummary', () => {
    it('counts local, remote, failed, and selected writes', () => {
        const rows = remoteDownloadRows(TIMES, ['0.5'], new Set(['1', '2']), {
            '1': { state: 'failed', message: 'Missing fields.' },
            '2': { state: 'downloading' }
        });
        expect(remoteDownloadSummary(rows)).toEqual({ local: 1, remote: 1, failed: 1, selected: 2 });
    });

    it('reports zero counts for an empty list', () => {
        expect(remoteDownloadSummary([])).toEqual({ local: 0, remote: 0, failed: 0, selected: 0 });
    });
});

describe('remoteTimeLabel', () => {
    it('uses the exact time directory name in seconds', () => {
        expect(remoteTimeLabel({ timeId: '0.5000001', value: 0.5000001, status: 'remote' })).toBe('0.5000001 s');
    });

    it('uses the caller-provided native time unit', () => {
        expect(remoteTimeLabel({ timeId: '2', value: 2, status: 'local' }, 'h')).toBe('2 h');
    });
});
