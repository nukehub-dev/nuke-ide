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
 * Sequential orchestrator for exact-time remote checkpoint downloads.
 *
 * The batch owns transfer ordering and confirmation only: it re-reads the
 * injected local inventory around each transfer, publishes per-time progress,
 * and returns a summary. It never imports React, Theia, a service, or the
 * filesystem, so the acceptance behavior is unit-tested with fakes.
 *
 * @module openfoam-studio/browser/widgets
 */

export const LOCAL_INVENTORY_UNAVAILABLE = 'The local checkpoint inventory is unavailable. Check the project runtime and try again.';

export const LOCAL_INVENTORY_LOST_BEFORE = 'The local write inventory became unavailable, so the download batch stopped.';

export const LOCAL_INVENTORY_LOST_AFTER = 'The local write inventory became unavailable after a download, so the batch stopped.';

export const DOWNLOADED_INVENTORY_UNAVAILABLE = 'The download finished, but the local write inventory is unavailable.';

export const DOWNLOADED_WRITE_MISSING = 'The download finished, but the write is missing from the local inventory.';

export const DOWNLOAD_FAILED = 'The download failed.';

/** Transfer state the batch publishes for one exact written time. */
export type RemoteBatchTransferState = 'queued' | 'downloading' | 'local' | 'failed';

/** Final per-time state, including writes skipped because they are already local. */
export interface RemoteBatchStatus {
    state: RemoteBatchTransferState;
    message?: string;
}

/** Counted outcome of one batch. `queued` writes were never attempted. */
export interface RemoteDownloadBatchSummary {
    downloaded: number;
    alreadyLocal: number;
    failed: number;
    queued: number;
    stopped: boolean;
    error?: string;
}

export interface RemoteDownloadBatchResult {
    summary: RemoteDownloadBatchSummary;
    statuses: Record<string, RemoteBatchStatus>;
}

/** Injected transfer, inventory, activity, and progress hooks. */
export interface RemoteDownloadBatchDependencies {
    fetch(timeId: string): Promise<{ success: boolean; message?: string }>;
    readLocalTimes(): Promise<string[] | undefined>;
    isActive(): boolean;
    isStopped(): boolean;
    onStatus?(timeId: string, state: RemoteBatchTransferState, message?: string): void;
    refresh?(): Promise<void> | void;
}

function compareTimeIds(left: string, right: string): number {
    const leftValue = Number(left);
    const rightValue = Number(right);
    if (Number.isFinite(leftValue) && Number.isFinite(rightValue) && leftValue !== rightValue) {
        return leftValue - rightValue;
    }
    return left < right ? -1 : left > right ? 1 : 0;
}

function uniqueTimes(timeIds: readonly string[]): string[] {
    return [...new Set(timeIds)].sort(compareTimeIds);
}

async function readInventory(dependencies: RemoteDownloadBatchDependencies): Promise<string[] | undefined> {
    try {
        return await dependencies.readLocalTimes();
    } catch {
        return undefined;
    }
}

/**
 * Transfer each requested exact time once, in ascending order.
 *
 * Already-local writes are skipped, a failed write does not stop later writes,
 * and a successful transfer is only published once the re-read inventory
 * contains it. Stop requests end scheduling after the current transfer; a
 * stale or unmounted batch returns without further progress updates.
 */
export async function runRemoteDownloadBatch(
    timeIds: readonly string[],
    dependencies: RemoteDownloadBatchDependencies
): Promise<RemoteDownloadBatchResult> {
    const requested = uniqueTimes(timeIds);
    const statuses: Record<string, RemoteBatchStatus> = {};
    for (const timeId of requested) {
        statuses[timeId] = { state: 'queued' };
    }
    const summary: RemoteDownloadBatchSummary = {
        downloaded: 0,
        alreadyLocal: 0,
        failed: 0,
        queued: requested.length,
        stopped: false
    };
    let local = new Set<string>();
    let stopped = false;

    const publish = (timeId: string, state: RemoteBatchTransferState, message?: string): void => {
        statuses[timeId] = message === undefined ? { state } : { state, message };
        dependencies.onStatus?.(timeId, state, message);
    };
    const finish = (error?: string): RemoteDownloadBatchResult => {
        if (error !== undefined) {
            summary.error = error;
        }
        summary.stopped = stopped;
        summary.queued = requested.filter((timeId) => statuses[timeId].state === 'queued' && !local.has(timeId)).length;
        return { summary, statuses };
    };

    if (requested.length === 0 || !dependencies.isActive()) {
        return finish();
    }
    for (const timeId of requested) {
        publish(timeId, 'queued');
    }

    let inventory = await readInventory(dependencies);
    if (!dependencies.isActive()) {
        return finish();
    }
    if (inventory === undefined) {
        return finish(LOCAL_INVENTORY_UNAVAILABLE);
    }
    local = new Set(inventory);

    for (const timeId of requested) {
        if (!dependencies.isActive()) {
            return finish();
        }
        if (dependencies.isStopped()) {
            stopped = true;
            break;
        }
        inventory = await readInventory(dependencies);
        if (!dependencies.isActive()) {
            return finish();
        }
        if (inventory === undefined) {
            publish(timeId, 'failed', LOCAL_INVENTORY_UNAVAILABLE);
            summary.failed++;
            return finish(LOCAL_INVENTORY_LOST_BEFORE);
        }
        local = new Set(inventory);
        if (local.has(timeId)) {
            publish(timeId, 'local');
            summary.alreadyLocal++;
            continue;
        }
        if (dependencies.isStopped()) {
            stopped = true;
            break;
        }

        publish(timeId, 'downloading');
        let outcome: { success: boolean; message?: string };
        try {
            outcome = await dependencies.fetch(timeId);
        } catch (failure) {
            outcome = { success: false, message: failure instanceof Error ? failure.message : String(failure) };
        }
        if (!dependencies.isActive()) {
            return finish();
        }
        if (!outcome.success) {
            publish(timeId, 'failed', outcome.message || DOWNLOAD_FAILED);
            summary.failed++;
            continue;
        }

        inventory = await readInventory(dependencies);
        if (!dependencies.isActive()) {
            return finish();
        }
        if (inventory === undefined) {
            publish(timeId, 'failed', DOWNLOADED_INVENTORY_UNAVAILABLE);
            summary.failed++;
            return finish(LOCAL_INVENTORY_LOST_AFTER);
        }
        local = new Set(inventory);
        if (!local.has(timeId)) {
            publish(timeId, 'failed', DOWNLOADED_WRITE_MISSING);
            summary.failed++;
            continue;
        }

        publish(timeId, 'local');
        summary.downloaded++;
        try {
            await dependencies.refresh?.();
        } catch {
            // The checkpoint is local; Results can refresh again later.
        }
        if (!dependencies.isActive()) {
            return finish();
        }
    }

    return finish();
}
