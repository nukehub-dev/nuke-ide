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
    DOWNLOADED_INVENTORY_UNAVAILABLE,
    DOWNLOADED_WRITE_MISSING,
    LOCAL_INVENTORY_LOST_AFTER,
    LOCAL_INVENTORY_LOST_BEFORE,
    LOCAL_INVENTORY_UNAVAILABLE,
    runRemoteDownloadBatch,
    type RemoteBatchTransferState,
    type RemoteDownloadBatchDependencies
} from './openfoam-remote-batch';

interface StatusCall {
    timeId: string;
    state: RemoteBatchTransferState;
    message?: string;
}

class BatchHarness {
    readonly dependencies: RemoteDownloadBatchDependencies;
    fetchOrder: string[] = [];
    statuses: StatusCall[] = [];
    reads = 0;
    refreshes = 0;
    inventory: string[] | undefined;
    active = true;
    stopped = false;
    onRead?: (read: number) => string[] | undefined;
    respond: (timeId: string) => { success: boolean; message?: string } = (timeId) => {
        this.inventory?.push(timeId);
        return { success: true };
    };

    constructor(inventory: string[] | undefined) {
        this.inventory = inventory === undefined ? undefined : [...inventory];
        this.dependencies = {
            readLocalTimes: async () => {
                this.reads++;
                if (this.onRead) {
                    return this.onRead(this.reads);
                }
                return this.inventory === undefined ? undefined : [...this.inventory];
            },
            fetch: async (timeId) => {
                this.fetchOrder.push(timeId);
                return this.respond(timeId);
            },
            isActive: () => this.active,
            isStopped: () => this.stopped,
            onStatus: (timeId, state, message) => {
                this.statuses.push(message === undefined ? { timeId, state } : { timeId, state, message });
            },
            refresh: () => {
                this.refreshes++;
            }
        };
    }
}

describe('runRemoteDownloadBatch', () => {
    it('deduplicates requested times and transfers them in ascending order', async () => {
        const harness = new BatchHarness([]);
        const result = await runRemoteDownloadBatch(['10', '2', '2', '0.5'], harness.dependencies);

        expect(harness.fetchOrder).toEqual(['0.5', '2', '10']);
        expect(harness.refreshes).toBe(3);
        expect(harness.statuses.filter((call) => call.state === 'queued').map((call) => call.timeId)).toEqual(['0.5', '2', '10']);
        expect(result.summary).toEqual({ downloaded: 3, alreadyLocal: 0, failed: 0, queued: 0, stopped: false });
        expect(result.statuses).toEqual({
            '0.5': { state: 'local' },
            '2': { state: 'local' },
            '10': { state: 'local' }
        });
    });

    it('skips a write that is already local without fetching it', async () => {
        const harness = new BatchHarness(['1']);
        const result = await runRemoteDownloadBatch(['2', '1'], harness.dependencies);

        expect(harness.fetchOrder).toEqual(['2']);
        expect(harness.refreshes).toBe(1);
        expect(result.summary).toEqual({ downloaded: 1, alreadyLocal: 1, failed: 0, queued: 0, stopped: false });
        expect(result.statuses).toEqual({
            '1': { state: 'local' },
            '2': { state: 'local' }
        });
    });

    it('continues after a failed fetch and keeps completed writes', async () => {
        const harness = new BatchHarness([]);
        harness.respond = (timeId) => {
            if (timeId === '2') {
                return { success: false, message: 'The remote archive was rejected.' };
            }
            harness.inventory?.push(timeId);
            return { success: true };
        };
        const result = await runRemoteDownloadBatch(['3', '1', '2'], harness.dependencies);

        expect(harness.fetchOrder).toEqual(['1', '2', '3']);
        expect(result.summary).toEqual({ downloaded: 2, alreadyLocal: 0, failed: 1, queued: 0, stopped: false });
        expect(result.statuses).toEqual({
            '1': { state: 'local' },
            '2': { state: 'failed', message: 'The remote archive was rejected.' },
            '3': { state: 'local' }
        });
    });

    it('stops scheduling after the current transfer and leaves the rest queued', async () => {
        const harness = new BatchHarness([]);
        harness.respond = (timeId) => {
            harness.inventory?.push(timeId);
            harness.stopped = true;
            return { success: true };
        };
        const result = await runRemoteDownloadBatch(['1', '2', '3'], harness.dependencies);

        expect(harness.fetchOrder).toEqual(['1']);
        expect(result.summary).toEqual({ downloaded: 1, alreadyLocal: 0, failed: 0, queued: 2, stopped: true });
        expect(result.statuses).toEqual({
            '1': { state: 'local' },
            '2': { state: 'queued' },
            '3': { state: 'queued' }
        });
    });

    it('aborts without a later fetch or status update when the batch becomes inactive', async () => {
        const harness = new BatchHarness([]);
        harness.respond = (timeId) => {
            harness.inventory?.push(timeId);
            harness.active = false;
            return { success: true };
        };
        const result = await runRemoteDownloadBatch(['1', '2'], harness.dependencies);

        expect(harness.fetchOrder).toEqual(['1']);
        expect(harness.refreshes).toBe(0);
        expect(harness.statuses).toEqual([
            { timeId: '1', state: 'queued' },
            { timeId: '2', state: 'queued' },
            { timeId: '1', state: 'downloading' }
        ]);
        expect(result.summary).toEqual({ downloaded: 0, alreadyLocal: 0, failed: 0, queued: 1, stopped: false });
    });

    it('stops before the first transfer when the local inventory is unavailable', async () => {
        const harness = new BatchHarness(undefined);
        const result = await runRemoteDownloadBatch(['1'], harness.dependencies);

        expect(harness.fetchOrder).toEqual([]);
        expect(harness.reads).toBe(1);
        expect(result.summary).toEqual({
            downloaded: 0,
            alreadyLocal: 0,
            failed: 0,
            queued: 1,
            stopped: false,
            error: LOCAL_INVENTORY_UNAVAILABLE
        });
        expect(result.statuses).toEqual({ '1': { state: 'queued' } });
    });

    it('stops before a later transfer when the re-read inventory is unavailable', async () => {
        const harness = new BatchHarness([]);
        harness.onRead = (read) => (read === 4 || !harness.inventory ? undefined : [...harness.inventory]);
        const result = await runRemoteDownloadBatch(['1', '2'], harness.dependencies);

        expect(harness.fetchOrder).toEqual(['1']);
        expect(result.summary).toEqual({
            downloaded: 1,
            alreadyLocal: 0,
            failed: 1,
            queued: 0,
            stopped: false,
            error: LOCAL_INVENTORY_LOST_BEFORE
        });
        expect(result.statuses).toEqual({
            '1': { state: 'local' },
            '2': { state: 'failed', message: LOCAL_INVENTORY_UNAVAILABLE }
        });
    });

    it('stops after a transfer when the re-read inventory is unavailable', async () => {
        const harness = new BatchHarness([]);
        harness.onRead = (read) => (read === 5 || !harness.inventory ? undefined : [...harness.inventory]);
        const result = await runRemoteDownloadBatch(['1', '2'], harness.dependencies);

        expect(harness.fetchOrder).toEqual(['1', '2']);
        expect(result.summary).toEqual({
            downloaded: 1,
            alreadyLocal: 0,
            failed: 1,
            queued: 0,
            stopped: false,
            error: LOCAL_INVENTORY_LOST_AFTER
        });
        expect(result.statuses).toEqual({
            '1': { state: 'local' },
            '2': { state: 'failed', message: DOWNLOADED_INVENTORY_UNAVAILABLE }
        });
    });

    it('marks a successful fetch failed when the write is missing from the inventory', async () => {
        const harness = new BatchHarness([]);
        harness.respond = () => ({ success: true });
        const result = await runRemoteDownloadBatch(['1'], harness.dependencies);

        expect(harness.fetchOrder).toEqual(['1']);
        expect(harness.refreshes).toBe(0);
        expect(result.summary).toEqual({ downloaded: 0, alreadyLocal: 0, failed: 1, queued: 0, stopped: false });
        expect(result.statuses).toEqual({
            '1': { state: 'failed', message: DOWNLOADED_WRITE_MISSING }
        });
    });
});
