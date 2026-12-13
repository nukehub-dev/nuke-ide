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

/**
 * Pure selection and status rules for batched remote checkpoint downloads.
 *
 * The model uses exact OpenFOAM time-directory names, so a queued transfer
 * never targets a rounded or inferred write. It never reads the filesystem or
 * React state; the widget supplies the current local inventory and transfer
 * statuses.
 *
 * @module openfoam-studio/browser/widgets
 */

/** Local availability or transfer state for one written time. */
export type RemoteDownloadStatus = 'local' | 'remote' | 'queued' | 'downloading' | 'failed';

/** One exact remote write with its local/transfer status. */
export interface RemoteDownloadRow {
    timeId: string;
    value: number;
    status: RemoteDownloadStatus;
    message?: string;
}

/** Transfer status reported by the widget while a batch is active. */
export interface RemoteDownloadState {
    state: 'queued' | 'downloading' | 'failed';
    message?: string;
}

function compareTimes(a: { id?: string; timeId?: string; value: number }, b: { id?: string; timeId?: string; value: number }): number {
    const delta = a.value - b.value;
    if (Number.isFinite(delta) && delta !== 0) {
        return delta;
    }
    const left = a.id ?? a.timeId ?? '';
    const right = b.id ?? b.timeId ?? '';
    return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Join exact remote times, local inventory, selection, and transfer state.
 *
 * Local writes always win over a transfer status and are never selectable.
 * Selected remote writes use their reported queued/downloading/failed state,
 * while unselected remote writes stay plain `remote`.
 */
export function remoteDownloadRows(
    times: readonly { id: string; value: number }[],
    localTimes: readonly string[],
    selected: ReadonlySet<string>,
    statuses: Readonly<Record<string, RemoteDownloadState>>
): RemoteDownloadRow[] {
    const local = new Set(localTimes);
    return [...times].sort(compareTimes).map((time) => {
        if (local.has(time.id)) {
            return { timeId: time.id, value: time.value, status: 'local' };
        }
        if (!selected.has(time.id)) {
            return { timeId: time.id, value: time.value, status: 'remote' };
        }
        const state = statuses[time.id];
        return {
            timeId: time.id,
            value: time.value,
            status: state?.state ?? 'queued',
            ...(state?.message ? { message: state.message } : {})
        };
    });
}

/**
 * Select every existing time between two exact endpoint ids, inclusive.
 *
 * Endpoints are compared by numeric value, so a reversed From/To pair still
 * selects the same range. Missing or non-finite endpoints select nothing.
 */
export function remoteRangeSelection(times: readonly { id: string; value: number }[], from: string, to: string): string[] {
    const values = new Map(times.map((time) => [time.id, time.value]));
    const start = values.get(from);
    const end = values.get(to);
    if (start === undefined || end === undefined || !Number.isFinite(start) || !Number.isFinite(end)) {
        return [];
    }
    const low = Math.min(start, end);
    const high = Math.max(start, end);
    return [...times]
        .filter((time) => Number.isFinite(time.value) && time.value >= low && time.value <= high)
        .sort(compareTimes)
        .map((time) => time.id);
}

/**
 * First selected transfer in ascending time order.
 *
 * Failed rows are eligible again, which gives Retry failed its ordering.
 * Local and already-downloading rows are never returned.
 */
export function nextRemoteDownload(rows: readonly RemoteDownloadRow[], selected: ReadonlySet<string>): RemoteDownloadRow | undefined {
    return [...rows].sort(compareTimes).find((row) => selected.has(row.timeId) && (row.status === 'queued' || row.status === 'failed'));
}

/** Count local, untouched remote, failed, and actively selected writes. */
export function remoteDownloadSummary(rows: readonly RemoteDownloadRow[]): {
    local: number;
    remote: number;
    failed: number;
    selected: number;
} {
    const summary = { local: 0, remote: 0, failed: 0, selected: 0 };
    for (const row of rows) {
        if (row.status === 'local') {
            summary.local++;
        } else if (row.status === 'remote') {
            summary.remote++;
        } else {
            summary.selected++;
            if (row.status === 'failed') {
                summary.failed++;
            }
        }
    }
    return summary;
}

/** Exact written-time label; custom OpenFOAM runs use seconds unless the caller supplies another unit. */
export function remoteTimeLabel(row: RemoteDownloadRow, unit = 's'): string {
    return `${row.timeId} ${unit}`;
}
