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

import * as React from '@theia/core/shared/react';
import { ConfirmDialog } from '@theia/core/lib/browser/dialogs';
import { NukeBadge, NukeCheckbox, NukeFormRow, NukeSection, NukeSelect, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import { OPENFOAM_REMOTE_TRANSFER_TIMEOUT_DEFAULT_SECONDS, remoteProfileProblem } from '../../common/openfoam-custom-state';
import type { CustomSolver, OpenFOAMRemoteProfile } from '../../common/openfoam-custom-state';
import type { OpenFOAMRemoteJob, OpenFOAMRemoteRequest, OpenFOAMRemoteResult, SavedFfnRun } from '../../common/openfoam-studio-protocol';
import type { OpenFOAMStateManager } from '../openfoam-state-manager';
import type { OpenFOAMFrontendService } from '../openfoam-studio-frontend-service';

import { OpenFOAMReadiness } from './openfoam-readiness';
import type { CustomReadiness } from './openfoam-readiness-model';
import { LOCAL_INVENTORY_UNAVAILABLE, runRemoteDownloadBatch, type RemoteBatchTransferState } from './openfoam-remote-batch';
import {
    nextRemoteDownload,
    remoteDownloadRows,
    remoteDownloadSummary,
    remoteRangeSelection,
    remoteTimeLabel
} from './openfoam-remote-download-model';
import type { RemoteDownloadStatus } from './openfoam-remote-download-model';

interface RemoteProps {
    projectFile: string;
    readiness: CustomReadiness;
    busy: boolean;
    solver?: CustomSolver;
    processes: number;
    runtimeRevision: number;
    stateManager: OpenFOAMStateManager;
    service: OpenFOAMFrontendService;
    runs: SavedFfnRun[];
    save: () => Promise<string | undefined>;
    refresh: (selectedRun?: string) => Promise<void>;
    onChoosePython?(): void;
    onReviewSource?(): void;
    recheck?(): void;
}

export interface OpenFOAMRemoteJobsHandle {
    focusProfile(): void;
    testConnection(): void;
}

const DEFAULT_PROFILE: OpenFOAMRemoteProfile = { host: '', mode: 'ssh' };

type RemoteDownloadState = { state: 'queued' | 'downloading' | 'failed'; message?: string };

const DOWNLOAD_STATUS_LABELS: Record<RemoteDownloadStatus, string> = {
    local: 'Local',
    remote: 'Remote',
    queued: 'Queued',
    downloading: 'Downloading',
    failed: 'Failed'
};

function downloadStatusTone(status: RemoteDownloadStatus): string {
    switch (status) {
        case 'local':
            return 'openfoam-tone-ok';
        case 'queued':
        case 'downloading':
            return 'openfoam-tone-warning';
        case 'failed':
            return 'openfoam-tone-error';
        default:
            return 'openfoam-tone-muted';
    }
}

export const OpenFOAMRemoteJobs = React.forwardRef<OpenFOAMRemoteJobsHandle, RemoteProps>(function OpenFOAMRemoteJobs(
    {
        projectFile,
        readiness,
        busy: localBusy,
        solver,
        processes,
        runtimeRevision,
        stateManager,
        service,
        runs,
        save,
        refresh,
        onChoosePython,
        onReviewSource,
        recheck
    }: RemoteProps,
    ref
): React.ReactElement {
    const [profile, setProfile] = React.useState<OpenFOAMRemoteProfile>(DEFAULT_PROFILE);
    const [ready, setReady] = React.useState(false);
    const [selected, select] = React.useState('');
    const [job, setJob] = React.useState<OpenFOAMRemoteJob>();
    const [time, setTime] = React.useState('');
    const [follow, setFollow] = React.useState(false);
    const [pending, setPending] = React.useState(false);
    const [message, setMessage] = React.useState('');
    const [error, setError] = React.useState('');
    const [connection, setConnection] = React.useState<{ key: string; result?: OpenFOAMRemoteResult }>();
    const [localTimes, setLocalTimes] = React.useState<string[]>([]);
    const [inventoryError, setInventoryError] = React.useState('');
    const [downloadSelection, setDownloadSelection] = React.useState<ReadonlySet<string>>(() => new Set());
    const [downloadStatuses, setDownloadStatuses] = React.useState<Record<string, RemoteDownloadState>>({});
    const [rangeFrom, setRangeFrom] = React.useState('');
    const [rangeTo, setRangeTo] = React.useState('');
    const [batchActive, setBatchActive] = React.useState(false);
    const [batchStopping, setBatchStopping] = React.useState(false);
    const connectionKey = JSON.stringify([
        profile.host,
        profile.mode,
        profile.bashrc ?? '',
        profile.transferTimeoutSeconds ?? '',
        solver,
        processes,
        runtimeRevision
    ]);
    const currentConnectionKey = React.useRef(connectionKey);
    currentConnectionKey.current = connectionKey;
    const currentCheck = connection?.key === connectionKey ? connection : undefined;
    const canSubmit = !localBusy && readiness.state === 'ready' && (!currentCheck || currentCheck.result?.success === true);
    const active = React.useRef(true);
    const busy = React.useRef(false);
    const connectionRequest = React.useRef(0);
    const inventoryRequest = React.useRef(0);
    const batchRunning = React.useRef(false);
    const stopDownloads = React.useRef(false);
    const batchToken = React.useRef(0);
    const attempts = runs.filter((run) => run.remote);
    const attempt = attempts.find((run) => run.id === selected);
    const target = attempt?.remote;
    const host = target?.host;
    const mode = target?.mode;
    const problem = remoteProfileProblem(profile);
    const running = job?.state === 'queued' || job?.state === 'running';
    const stopped = job?.state === 'succeeded' || job?.state === 'failed' || job?.state === 'cancelled';
    const cleanupHint = !target
        ? 'Choose a remote attempt before cleaning up its remote directory.'
        : running
          ? 'Cancel the remote job and wait for it to stop before cleaning up its remote directory.'
          : pending || batchActive
            ? 'Wait for the current remote operation to finish before cleaning up.'
            : 'Remove the remote directory for the selected attempt. Local copies already downloaded are not affected.';
    const times = stopped ? job.times.filter((timeId) => Number(timeId) > 0) : [];
    const choice = times.includes(time) ? time : times.at(-1);
    const profileKey = JSON.stringify([
        profile.host,
        profile.mode,
        profile.bashrc ?? '',
        profile.partition ?? '',
        profile.minutes ?? '',
        profile.transferTimeoutSeconds ?? ''
    ]);
    const targetKey = target ? `${target.host}|${target.mode}` : '';
    const jobKey = job ? `${job.jobId ?? ''}|${job.state}|${job.times.join(',')}` : '';
    const batchKey = JSON.stringify([selected, targetKey, profileKey, jobKey]);
    const currentBatchKey = React.useRef(batchKey);
    currentBatchKey.current = batchKey;
    const downloadTimes = times.map((timeId) => ({ id: timeId, value: Number(timeId) }));
    const downloadRows = remoteDownloadRows(downloadTimes, localTimes, downloadSelection, downloadStatuses);
    const downloadSummary = remoteDownloadSummary(downloadRows);
    const nextDownload = nextRemoteDownload(downloadRows, downloadSelection);
    const retryDownload = nextDownload?.status === 'failed';
    const localTimeSet = new Set(localTimes);

    React.useEffect(() => {
        active.current = true;
        void stateManager.getProjectRuntime(projectFile).then(
            (runtime) => {
                if (active.current) {
                    setProfile(runtime?.remote ?? DEFAULT_PROFILE);
                    setReady(true);
                }
            },
            (failure) => {
                if (active.current) {
                    setError(String(failure));
                }
            }
        );
        return () => {
            active.current = false;
        };
    }, [stateManager, projectFile]);

    const updateProfile = (next: OpenFOAMRemoteProfile) => {
        connectionRequest.current++;
        setConnection(undefined);
        setProfile(next);
    };

    const testConnection = async () => {
        if (batchRunning.current || problem || !solver || (currentCheck && !currentCheck.result)) {
            return;
        }
        const request = ++connectionRequest.current;
        setConnection({ key: connectionKey });
        let result: OpenFOAMRemoteResult;
        try {
            result = await service.remoteJob({ projectFile, action: 'check', remoteProfile: profile, solver, processes });
        } catch {
            result = {
                success: false,
                findings: [{ code: 'openfoam.remote-check-failed', severity: 'error', message: 'The connection check could not complete.' }]
            };
        }
        if (active.current && request === connectionRequest.current && currentConnectionKey.current === connectionKey) {
            setConnection({ key: connectionKey, result });
        }
    };

    const focusProfile = () => {
        document.getElementById('openfoam-remote-profile-host')?.focus();
    };

    React.useImperativeHandle(ref, () => ({ focusProfile, testConnection: () => void testConnection() }));

    React.useEffect(
        () => () => {
            batchToken.current++;
            stopDownloads.current = true;
        },
        []
    );

    const readLocalTimes = React.useCallback(
        async (runId: string): Promise<string[] | undefined> => {
            try {
                const inventory = await service.listRemoteCheckpoints({ projectFile, runId });
                return inventory.success ? inventory.times : undefined;
            } catch {
                return undefined;
            }
        },
        [projectFile, service]
    );

    React.useEffect(() => {
        if (!stopped || !selected) {
            inventoryRequest.current++;
            setLocalTimes([]);
            setInventoryError('');
            return;
        }
        const request = ++inventoryRequest.current;
        let cancelled = false;
        void readLocalTimes(selected).then((inventory) => {
            if (!cancelled && active.current && request === inventoryRequest.current) {
                if (inventory) {
                    setLocalTimes(inventory);
                    setInventoryError('');
                } else {
                    setInventoryError(LOCAL_INVENTORY_UNAVAILABLE);
                }
            }
        });
        return () => {
            cancelled = true;
        };
    }, [job, readLocalTimes, selected, stopped]);

    const resetRemoteDownloads = React.useCallback(() => {
        inventoryRequest.current++;
        batchToken.current++;
        stopDownloads.current = false;
        setLocalTimes([]);
        setInventoryError('');
        setDownloadSelection(new Set());
        setDownloadStatuses({});
        setRangeFrom('');
        setRangeTo('');
        setBatchActive(false);
        setBatchStopping(false);
    }, []);

    const toggleDownloadTime = (timeId: string, checked: boolean) => {
        setDownloadSelection((previous) => {
            const next = new Set(previous);
            if (checked) {
                next.add(timeId);
            } else {
                next.delete(timeId);
            }
            return next;
        });
    };

    const selectAllRemote = () => {
        setDownloadSelection(new Set(downloadRows.filter((row) => row.status !== 'local').map((row) => row.timeId)));
    };

    const selectMissing = () => {
        setDownloadSelection((previous) => {
            const next = new Set(previous);
            for (const row of downloadRows) {
                if (row.status === 'remote') {
                    next.add(row.timeId);
                }
            }
            return next;
        });
    };

    const selectDownloadRange = () => {
        const within = remoteRangeSelection(downloadTimes, rangeFrom, rangeTo).filter((timeId) => !localTimeSet.has(timeId));
        if (within.length === 0) {
            setError('The selected range contains no remote writes to download.');
            return;
        }
        setError('');
        setDownloadSelection((previous) => {
            const next = new Set(previous);
            for (const timeId of within) {
                next.add(timeId);
            }
            return next;
        });
    };

    const stopDownloadBatch = () => {
        if (!batchRunning.current) {
            return;
        }
        stopDownloads.current = true;
        setBatchStopping(true);
    };

    const startDownloadBatch = async () => {
        if (batchRunning.current || batchActive || pending) {
            return;
        }
        const runId = selected;
        const pinned = target;
        const currentJob = job;
        const pinnedAttempt = attempts.find((run) => run.id === runId);
        if (
            !runId ||
            !pinned ||
            !currentJob ||
            !stopped ||
            !pinnedAttempt?.remote ||
            pinnedAttempt.remote.host !== pinned.host ||
            pinnedAttempt.remote.mode !== pinned.mode
        ) {
            setError('Choose a stopped remote attempt before downloading written times.');
            return;
        }
        const requested = times.filter((timeId) => downloadSelection.has(timeId) && !localTimeSet.has(timeId));
        if (requested.length === 0) {
            setError('Select at least one remote write that is not stored locally.');
            return;
        }
        const selectedIds = new Set(requested);
        const batchKey = currentBatchKey.current;
        const token = ++batchToken.current;
        inventoryRequest.current++;
        batchRunning.current = true;
        stopDownloads.current = false;
        setDownloadSelection(selectedIds);
        setBatchActive(true);
        setBatchStopping(false);
        setInventoryError('');
        setError('');
        setMessage('');

        const updateDownloadStatus = (timeId: string, state: RemoteBatchTransferState, statusMessage?: string) => {
            setDownloadStatuses((previous) => {
                const next = { ...previous };
                if (state === 'local') {
                    delete next[timeId];
                } else {
                    next[timeId] = statusMessage === undefined ? { state } : { state, message: statusMessage };
                }
                return next;
            });
        };

        try {
            const result = await runRemoteDownloadBatch(requested, {
                fetch: async (timeId) => {
                    try {
                        const response = await service.remoteJob({
                            projectFile,
                            action: 'fetch',
                            remoteProfile: pinned,
                            runId,
                            timeId
                        });
                        return { success: response.success, message: (response.findings ?? [])[0]?.message };
                    } catch (failure) {
                        return {
                            success: false,
                            message: failure instanceof Error ? failure.message : String(failure)
                        };
                    }
                },
                readLocalTimes: async () => {
                    const inventory = await readLocalTimes(runId);
                    if (inventory && active.current && token === batchToken.current && currentBatchKey.current === batchKey) {
                        setLocalTimes(inventory);
                        setInventoryError('');
                    }
                    return inventory;
                },
                isActive: () => active.current && token === batchToken.current && currentBatchKey.current === batchKey,
                isStopped: () => stopDownloads.current,
                onStatus: updateDownloadStatus,
                refresh: () => refresh(runId)
            });
            if (active.current && token === batchToken.current) {
                const guardLost = currentBatchKey.current !== batchKey;
                if (result.summary.error) {
                    setError(result.summary.error);
                }
                if (guardLost) {
                    setError('The selected remote attempt or job changed, so the download batch stopped.');
                }
                const parts: string[] = [];
                if (result.summary.downloaded > 0) {
                    parts.push(`${result.summary.downloaded} downloaded`);
                }
                if (result.summary.alreadyLocal > 0) {
                    parts.push(`${result.summary.alreadyLocal} already local`);
                }
                if (result.summary.failed > 0) {
                    parts.push(`${result.summary.failed} failed`);
                }
                if (result.summary.queued > 0) {
                    parts.push(`${result.summary.queued} still queued`);
                }
                if (parts.length > 0) {
                    const stoppedEarly = result.summary.stopped && result.summary.queued > 0;
                    setMessage(`${parts.join(', ')}.${stoppedEarly ? ' Downloads stopped after the current transfer.' : ''}`);
                } else if (!result.summary.error) {
                    setMessage('No writes were downloaded.');
                }
            }
        } finally {
            batchRunning.current = false;
            if (active.current && token === batchToken.current) {
                setBatchActive(false);
                setBatchStopping(false);
            }
        }
    };

    const persist = async () => {
        const runtime = await stateManager.getProjectRuntime(projectFile);
        await stateManager.setProjectRuntime(projectFile, { ...runtime, remote: profile });
    };
    const invoke = React.useCallback(
        async (action: Exclude<OpenFOAMRemoteRequest['action'], 'check'>, automatic = false) => {
            const existing = host && mode ? { host, mode } : undefined;
            if (batchRunning.current || busy.current || (action === 'submit' ? !!problem || !canSubmit : !existing)) {
                return;
            }
            busy.current = true;
            setPending(true);
            if (!automatic) {
                setError('');
                setMessage('');
            }
            try {
                if (action === 'submit') {
                    if ((await save()) !== projectFile) {
                        throw new Error('Save the case before submitting it.');
                    }
                    const runtime = await stateManager.getProjectRuntime(projectFile);
                    await stateManager.setProjectRuntime(projectFile, { ...runtime, remote: profile });
                }
                const result = await service.remoteJob({
                    projectFile,
                    action,
                    remoteProfile: action === 'submit' ? profile : existing!,
                    runId: action === 'submit' ? undefined : selected,
                    timeId: action === 'fetch' ? choice : undefined
                });
                if (!active.current) {
                    return;
                }
                if (action === 'submit' && result.runId) {
                    resetRemoteDownloads();
                    setJob(undefined);
                    setTime('');
                    select(result.runId);
                    await refresh();
                }
                if (!result.success) {
                    throw new Error((result.findings ?? [])[0]?.message ?? 'The remote operation failed.');
                }
                if (result.job) {
                    setJob(result.job);
                    setFollow(
                        (previous) =>
                            (action === 'submit' || previous) &&
                            !['missing', 'succeeded', 'failed', 'cancelled'].includes(result.job!.state)
                    );
                    if (!result.downloadedTime && ['succeeded', 'failed', 'cancelled'].includes(result.job.state)) {
                        await refresh();
                    }
                }
                if (result.downloadedTime) {
                    setMessage(`Downloaded ${result.downloadedTime} s. Open Results to inspect the fields or continue locally.`);
                    await refresh(result.runId);
                }
                setError('');
            } catch (failure) {
                if (active.current) {
                    setError(failure instanceof Error ? failure.message : String(failure));
                }
            } finally {
                busy.current = false;
                if (active.current) {
                    setPending(false);
                }
            }
        },
        [canSubmit, choice, host, mode, problem, profile, projectFile, refresh, resetRemoteDownloads, save, selected, service, stateManager]
    );

    const cleanupRemoteJob = async () => {
        const runId = selected;
        const pinned = target;
        if (batchRunning.current || busy.current || !runId || !pinned || running) {
            return;
        }
        const confirmed = await new ConfirmDialog({
            title: 'Clean up remote attempt?',
            msg:
                `Remove the remote directory for attempt ${runId.slice(0, 8)} on ${pinned.host}? ` +
                'Writes that have not been downloaded yet will no longer be available from the remote host. ' +
                'Local copies already downloaded are not affected. This cannot be undone.',
            ok: 'Clean up',
            cancel: 'Cancel'
        }).open();
        if (confirmed !== true || !active.current || batchRunning.current || busy.current) {
            return;
        }
        busy.current = true;
        setPending(true);
        setError('');
        setMessage('');
        try {
            const result = await service.remoteJob({
                projectFile,
                action: 'cleanup',
                remoteProfile: pinned,
                runId
            });
            if (!active.current) {
                return;
            }
            if (!result.success) {
                throw new Error((result.findings ?? [])[0]?.message ?? 'The remote cleanup failed.');
            }
            setMessage(
                result.cleanup?.removed
                    ? `Removed the remote directory for this attempt (was ${result.cleanup.state}).`
                    : result.cleanup?.state === 'missing'
                      ? 'The remote directory for this attempt is already absent; nothing was removed.'
                      : 'Remote cleanup completed; the remote directory was not removed.'
            );
            try {
                const statusResult = await service.remoteJob({
                    projectFile,
                    action: 'status',
                    remoteProfile: pinned,
                    runId
                });
                if (active.current && statusResult.success && statusResult.job) {
                    setJob(statusResult.job);
                    setFollow((previous) => previous && !['missing', 'succeeded', 'failed', 'cancelled'].includes(statusResult.job!.state));
                }
            } catch {
                // Cleanup already succeeded; the next manual status refresh updates the job line.
            }
        } catch (failure) {
            if (active.current) {
                setError(failure instanceof Error ? failure.message : String(failure));
            }
        } finally {
            busy.current = false;
            if (active.current) {
                setPending(false);
            }
        }
    };

    React.useEffect(() => {
        if (follow && host) {
            const timer = window.setInterval(() => void invoke('status', true), 4000);
            return () => window.clearInterval(timer);
        }
    }, [follow, host, invoke]);

    return (
        <NukeSection title="Remote runs" icon="remote" className="openfoam-section">
            <OpenFOAMReadiness
                action="remote"
                readiness={readiness}
                actions={{
                    onChoosePython,
                    onReviewSource
                }}
            />
            <div className="openfoam-form-grid">
                <NukeFormRow label="Remote launcher">
                    <NukeSelect
                        ariaLabel="Remote launcher"
                        value={profile.mode}
                        disabled={!ready || pending || batchActive}
                        options={[
                            { value: 'ssh', label: 'SSH' },
                            { value: 'slurm', label: 'Slurm over SSH' }
                        ]}
                        onChange={(value) => updateProfile({ ...profile, mode: value === 'slurm' ? 'slurm' : 'ssh' })}
                    />
                </NukeFormRow>
                <NukeFormRow label="SSH host">
                    <input
                        id="openfoam-remote-profile-host"
                        aria-label="SSH host"
                        className="theia-input"
                        value={profile.host}
                        placeholder="alias or user@host"
                        disabled={!ready || pending || batchActive}
                        onChange={(event) => updateProfile({ ...profile, host: event.currentTarget.value.trim() })}
                    />
                </NukeFormRow>
                <NukeFormRow label="Remote OpenFOAM setup script">
                    <input
                        aria-label="Remote OpenFOAM setup script"
                        className="theia-input"
                        value={profile.bashrc ?? ''}
                        placeholder="Optional absolute path"
                        disabled={!ready || pending || batchActive}
                        onChange={(event) => updateProfile({ ...profile, bashrc: event.currentTarget.value || undefined })}
                    />
                </NukeFormRow>
                <NukeFormRow
                    label="Transfer timeout (seconds)"
                    hint={`Leave empty for the default ${OPENFOAM_REMOTE_TRANSFER_TIMEOUT_DEFAULT_SECONDS} seconds.`}
                >
                    <input
                        aria-label="Transfer timeout (seconds)"
                        className="theia-input"
                        type="number"
                        min={60}
                        max={86400}
                        value={profile.transferTimeoutSeconds ?? ''}
                        placeholder={String(OPENFOAM_REMOTE_TRANSFER_TIMEOUT_DEFAULT_SECONDS)}
                        disabled={!ready || pending || batchActive}
                        onChange={(event) =>
                            updateProfile({
                                ...profile,
                                transferTimeoutSeconds: event.currentTarget.value === '' ? undefined : event.currentTarget.valueAsNumber
                            })
                        }
                    />
                </NukeFormRow>
                {profile.mode === 'slurm' && (
                    <>
                        <NukeFormRow label="Slurm partition">
                            <input
                                aria-label="Slurm partition"
                                className="theia-input"
                                value={profile.partition ?? ''}
                                placeholder="Cluster default"
                                disabled={!ready || pending || batchActive}
                                onChange={(event) => updateProfile({ ...profile, partition: event.currentTarget.value || undefined })}
                            />
                        </NukeFormRow>
                        <NukeFormRow label="Slurm time limit (minutes)">
                            <input
                                aria-label="Slurm time limit (minutes)"
                                className="theia-input"
                                type="number"
                                min={1}
                                max={10080}
                                value={profile.minutes ?? ''}
                                placeholder="60"
                                disabled={!ready || pending || batchActive}
                                onChange={(event) =>
                                    setProfile({
                                        ...profile,
                                        minutes: event.currentTarget.value === '' ? undefined : event.currentTarget.valueAsNumber
                                    })
                                }
                            />
                        </NukeFormRow>
                    </>
                )}
            </div>
            {ready && problem && <p className="openfoam-hint">{problem}</p>}
            {ready && !problem && (
                <div className="openfoam-action-readiness">
                    <p className="openfoam-hint" role="status">
                        {profile.mode === 'slurm' ? 'Slurm' : 'SSH'} · {profile.host} ·{' '}
                        {!currentCheck
                            ? 'Connection unchecked'
                            : !currentCheck.result
                              ? 'Testing connection…'
                              : currentCheck.result.success
                                ? 'Connection ready'
                                : 'Connection check failed'}
                    </p>
                    <p className="openfoam-hint">
                        Remote source <code>{profile.bashrc || 'Host login environment'}</code>
                        {profile.mode === 'slurm' && profile.partition && (
                            <>
                                {' '}
                                · Partition <code>{profile.partition}</code>
                            </>
                        )}
                    </p>
                    {currentCheck?.result?.connection?.openfoamVersion && (
                        <p className="openfoam-hint">
                            Remote OpenFOAM {currentCheck.result.connection.openfoamVersion}
                            {readiness.runtime?.openfoamVersion &&
                                readiness.runtime.openfoamVersion !== currentCheck.result.connection.openfoamVersion &&
                                ` · Local OpenFOAM is ${readiness.runtime.openfoamVersion}. Verify case compatibility before submitting.`}
                        </p>
                    )}
                    {currentCheck?.result?.connection?.tools.length ? (
                        <p className="openfoam-hint">Available on the host · {currentCheck.result.connection.tools.join(', ')}</p>
                    ) : null}
                    {(currentCheck?.result?.findings ?? []).map(({ code, message, suggestion }) => (
                        <p className="openfoam-hint" key={code}>
                            {message} {suggestion}
                        </p>
                    ))}
                </div>
            )}
            <div className="openfoam-form-footer openfoam-remote-footer">
                <button
                    type="button"
                    className="theia-button secondary"
                    aria-label="Edit remote profile for Run remotely"
                    onClick={focusProfile}
                >
                    Edit remote profile
                </button>
                <button
                    type="button"
                    className="theia-button secondary"
                    aria-label="Check again for Run remotely"
                    disabled={!ready || pending || batchActive || recheck === undefined}
                    onClick={() => recheck?.()}
                >
                    Check again
                </button>
                <button
                    type="button"
                    className="theia-button secondary"
                    disabled={!!problem || !ready || pending || batchActive}
                    onClick={() =>
                        void persist().then(
                            () => {
                                setError('');
                                setMessage('Remote runtime saved for this project.');
                            },
                            (failure) => setError(String(failure))
                        )
                    }
                >
                    Save remote profile
                </button>
                <button
                    type="button"
                    className="theia-button secondary"
                    aria-label="Test connection for Run remotely"
                    disabled={!!problem || !ready || pending || batchActive || !solver || Boolean(currentCheck && !currentCheck.result)}
                    onClick={() => void testConnection()}
                >
                    Test connection
                </button>
                <button
                    type="button"
                    className="theia-button primary"
                    disabled={!!problem || !ready || pending || batchActive || !canSubmit}
                    onClick={() => void invoke('submit')}
                >
                    Submit remote run
                </button>
            </div>
            {attempts.length > 0 && (
                <>
                    <div className="openfoam-form-grid">
                        <NukeFormRow label="Remote attempt">
                            <NukeSelect
                                ariaLabel="Remote attempt"
                                value={selected}
                                disabled={pending || batchActive}
                                options={[
                                    { value: '', label: 'Choose an attempt' },
                                    ...attempts.map((run) => ({
                                        value: run.id,
                                        label: `${run.id.slice(0, 8)} · ${run.remote!.host} · ${run.remote!.mode}`
                                    }))
                                ]}
                                onChange={(value) => {
                                    resetRemoteDownloads();
                                    select(value);
                                    setJob(undefined);
                                    setTime('');
                                    setFollow(false);
                                    setMessage('');
                                    setError('');
                                }}
                            />
                        </NukeFormRow>
                        {!!times.length && (
                            <NukeFormRow label="Written time to download">
                                <NukeSelect
                                    ariaLabel="Written time to download"
                                    value={choice ?? ''}
                                    disabled={pending || batchActive}
                                    options={times.map((value) => ({ value, label: `${value} s` }))}
                                    onChange={setTime}
                                />
                            </NukeFormRow>
                        )}
                    </div>
                    <div className="openfoam-form-footer openfoam-remote-footer">
                        <button
                            type="button"
                            className="theia-button secondary"
                            disabled={!target || pending || batchActive}
                            onClick={() => void invoke('status')}
                        >
                            Refresh remote status
                        </button>
                        <Tooltip content={cleanupHint} position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary"
                                aria-label="Clean up remote directory for selected attempt"
                                disabled={!target || running || pending || batchActive}
                                onClick={() => void cleanupRemoteJob()}
                            >
                                Clean up remote directory
                            </button>
                        </Tooltip>
                        {target && !stopped && (
                            <label>
                                <input
                                    type="checkbox"
                                    checked={follow}
                                    disabled={batchActive}
                                    onChange={(event) => setFollow(event.currentTarget.checked)}
                                />
                                Follow progress
                            </label>
                        )}
                        {running && (
                            <button
                                type="button"
                                className="theia-button secondary"
                                disabled={pending || batchActive}
                                onClick={() => void invoke('cancel')}
                            >
                                Cancel remote job
                            </button>
                        )}
                        {choice && (
                            <button
                                type="button"
                                className="theia-button secondary"
                                disabled={pending || batchActive}
                                onClick={() => void invoke('fetch')}
                            >
                                Download selected time
                            </button>
                        )}
                    </div>
                    {job && stopped && times.length > 0 && (
                        <div className="openfoam-remote-downloads">
                            <div className="openfoam-remote-download-head">
                                <span className="openfoam-remote-download-title">Batch downloads</span>
                                <span className="openfoam-hint" role="status">
                                    {downloadSummary.selected} selected · {downloadSummary.local} local · {downloadSummary.remote} remote
                                    {downloadSummary.failed > 0 ? ` · ${downloadSummary.failed} failed` : ''}
                                </span>
                            </div>
                            <div className="openfoam-remote-download-toolbar">
                                <Tooltip content="Select every written time that is not stored locally." position="bottom">
                                    <button
                                        type="button"
                                        className="theia-button secondary"
                                        disabled={pending || batchActive || !downloadRows.some((row) => row.status !== 'local')}
                                        onClick={selectAllRemote}
                                    >
                                        Select all remote
                                    </button>
                                </Tooltip>
                                <Tooltip content="Add remote writes that are not queued or stored locally." position="bottom">
                                    <button
                                        type="button"
                                        className="theia-button secondary"
                                        disabled={pending || batchActive || !downloadRows.some((row) => row.status === 'remote')}
                                        onClick={selectMissing}
                                    >
                                        Select missing
                                    </button>
                                </Tooltip>
                                <Tooltip content="Clear the queued download selection." position="bottom">
                                    <button
                                        type="button"
                                        className="theia-button secondary"
                                        disabled={pending || batchActive || downloadSelection.size === 0}
                                        onClick={() => setDownloadSelection(new Set())}
                                    >
                                        Clear selection
                                    </button>
                                </Tooltip>
                            </div>
                            <div className="openfoam-form-grid openfoam-remote-download-range">
                                <NukeFormRow label="Range from">
                                    <NukeSelect
                                        ariaLabel="Range from"
                                        value={rangeFrom}
                                        placeholder="Choose a time"
                                        disabled={pending || batchActive}
                                        options={times.map((value) => ({ value, label: `${value} s` }))}
                                        onChange={setRangeFrom}
                                    />
                                </NukeFormRow>
                                <NukeFormRow label="Range to">
                                    <NukeSelect
                                        ariaLabel="Range to"
                                        value={rangeTo}
                                        placeholder="Choose a time"
                                        disabled={pending || batchActive}
                                        options={times.map((value) => ({ value, label: `${value} s` }))}
                                        onChange={setRangeTo}
                                    />
                                </NukeFormRow>
                                <NukeFormRow label="Range selection">
                                    <Tooltip content="Select every remote write between the two chosen times." position="bottom">
                                        <button
                                            type="button"
                                            className="theia-button secondary"
                                            disabled={pending || batchActive || !rangeFrom || !rangeTo}
                                            onClick={selectDownloadRange}
                                        >
                                            Select range
                                        </button>
                                    </Tooltip>
                                </NukeFormRow>
                            </div>
                            <div className="openfoam-remote-download-toolbar">
                                <Tooltip
                                    content={
                                        retryDownload
                                            ? 'Retry failed writes and download any queued writes one at a time.'
                                            : 'Download the selected writes one at a time.'
                                    }
                                    position="bottom"
                                >
                                    <button
                                        type="button"
                                        className="theia-button primary"
                                        disabled={pending || batchActive || !nextDownload}
                                        onClick={() => void startDownloadBatch()}
                                    >
                                        {retryDownload ? 'Retry failed' : 'Download selected times'}
                                    </button>
                                </Tooltip>
                                {batchActive && (
                                    <Tooltip content="Stop after the current transfer. The remote job is not cancelled." position="bottom">
                                        <button
                                            type="button"
                                            className="theia-button secondary"
                                            disabled={batchStopping}
                                            onClick={stopDownloadBatch}
                                        >
                                            Stop downloads
                                        </button>
                                    </Tooltip>
                                )}
                            </div>
                            {batchStopping && <p role="status">Stopping after the current transfer…</p>}
                            {inventoryError && (
                                <p className="openfoam-hint" role="alert">
                                    {inventoryError}
                                </p>
                            )}
                            <ul className="openfoam-remote-time-list" aria-label="Remote written times">
                                {downloadRows.map((row) => (
                                    <li className="openfoam-remote-time-row" key={row.timeId}>
                                        <NukeCheckbox
                                            checked={row.status === 'local' || downloadSelection.has(row.timeId)}
                                            disabled={row.status === 'local' || pending || batchActive}
                                            ariaLabel={`Download written time ${remoteTimeLabel(row)}`}
                                            onChange={(checked) => toggleDownloadTime(row.timeId, checked)}
                                        >
                                            <span className="openfoam-remote-time-label">{remoteTimeLabel(row)}</span>
                                        </NukeCheckbox>
                                        <NukeBadge className={downloadStatusTone(row.status)}>
                                            {DOWNLOAD_STATUS_LABELS[row.status]}
                                        </NukeBadge>
                                        {row.message && <span className="openfoam-remote-time-message">{row.message}</span>}
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                </>
            )}
            {job && (
                <p role="status">
                    Remote job {job.state}
                    {job.jobId ? ` · Slurm job ${job.jobId}` : ''}
                </p>
            )}
            {job?.logTail && (
                <pre className="openfoam-log" aria-label="Remote solver log" tabIndex={0}>
                    {job.logTail}
                </pre>
            )}
            {pending && <p role="status">Contacting the remote host…</p>}
            {message && <p role="status">{message}</p>}
            {error && <p role="alert">{error}</p>}
        </NukeSection>
    );
});
