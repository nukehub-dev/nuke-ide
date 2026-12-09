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

import * as React from '@theia/core/shared/react';
import { NukeFormRow, NukeSection, NukeSelect } from 'nuke-essentials/lib/theme/browser/components';
import { remoteProfileProblem } from '../../common/openfoam-custom-state';
import type { OpenFOAMRemoteProfile } from '../../common/openfoam-custom-state';
import type { OpenFOAMRemoteJob, OpenFOAMRemoteRequest, SavedFfnRun } from '../../common/openfoam-studio-protocol';
import type { OpenFOAMStateManager } from '../openfoam-state-manager';
import type { OpenFOAMFrontendService } from '../openfoam-studio-frontend-service';

interface RemoteProps {
    projectFile: string;
    canSubmit: boolean;
    stateManager: OpenFOAMStateManager;
    service: OpenFOAMFrontendService;
    runs: SavedFfnRun[];
    save: () => Promise<string | undefined>;
    refresh: (selectedRun?: string) => Promise<void>;
}

const DEFAULT_PROFILE: OpenFOAMRemoteProfile = { host: '', mode: 'ssh' };

export function OpenFOAMRemoteJobs({
    projectFile,
    canSubmit,
    stateManager,
    service,
    runs,
    save,
    refresh
}: RemoteProps): React.ReactElement {
    const [profile, setProfile] = React.useState<OpenFOAMRemoteProfile>(DEFAULT_PROFILE);
    const [ready, setReady] = React.useState(false);
    const [selected, select] = React.useState('');
    const [job, setJob] = React.useState<OpenFOAMRemoteJob>();
    const [time, setTime] = React.useState('');
    const [follow, setFollow] = React.useState(false);
    const [pending, setPending] = React.useState(false);
    const [message, setMessage] = React.useState('');
    const [error, setError] = React.useState('');
    const active = React.useRef(true);
    const busy = React.useRef(false);
    const attempts = runs.filter((run) => run.remote);
    const attempt = attempts.find((run) => run.id === selected);
    const target = attempt?.remote;
    const host = target?.host;
    const mode = target?.mode;
    const problem = remoteProfileProblem(profile);
    const running = job?.state === 'queued' || job?.state === 'running';
    const stopped = job?.state === 'succeeded' || job?.state === 'failed' || job?.state === 'cancelled';
    const times = stopped ? job.times.filter((timeId) => Number(timeId) > 0) : [];
    const choice = times.includes(time) ? time : times.at(-1);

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

    const persist = async () => {
        const runtime = await stateManager.getProjectRuntime(projectFile);
        await stateManager.setProjectRuntime(projectFile, { ...runtime, remote: profile });
    };
    const invoke = React.useCallback(
        async (action: OpenFOAMRemoteRequest['action'], automatic = false) => {
            const existing = host && mode ? { host, mode } : undefined;
            if (busy.current || (action === 'submit' ? !!problem : !existing)) {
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
                    setJob(undefined);
                    setTime('');
                    select(result.runId);
                    await refresh();
                }
                if (!result.success) {
                    throw new Error(result.findings[0]?.message ?? 'The remote operation failed.');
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
        [choice, host, mode, problem, profile, projectFile, refresh, save, selected, service, stateManager]
    );

    React.useEffect(() => {
        if (follow && host) {
            const timer = window.setInterval(() => void invoke('status', true), 4000);
            return () => window.clearInterval(timer);
        }
    }, [follow, host, invoke]);

    return (
        <NukeSection title="Remote runs" icon="remote" className="openfoam-section">
            <p className="openfoam-hint">Studio builds the mesh locally and sends the generated case to a configured SSH host.</p>
            <div className="openfoam-form-grid">
                <NukeFormRow label="Remote launcher">
                    <NukeSelect
                        ariaLabel="Remote launcher"
                        value={profile.mode}
                        disabled={!ready || pending}
                        options={[
                            { value: 'ssh', label: 'SSH' },
                            { value: 'slurm', label: 'Slurm over SSH' }
                        ]}
                        onChange={(value) => setProfile({ ...profile, mode: value === 'slurm' ? 'slurm' : 'ssh' })}
                    />
                </NukeFormRow>
                <NukeFormRow label="SSH host">
                    <input
                        aria-label="SSH host"
                        className="theia-input"
                        value={profile.host}
                        placeholder="alias or user@host"
                        disabled={!ready || pending}
                        onChange={(event) => setProfile({ ...profile, host: event.currentTarget.value.trim() })}
                    />
                </NukeFormRow>
                <NukeFormRow label="Remote OpenFOAM setup script">
                    <input
                        aria-label="Remote OpenFOAM setup script"
                        className="theia-input"
                        value={profile.bashrc ?? ''}
                        placeholder="Optional absolute path"
                        disabled={!ready || pending}
                        onChange={(event) => setProfile({ ...profile, bashrc: event.currentTarget.value || undefined })}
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
                                disabled={!ready || pending}
                                onChange={(event) => setProfile({ ...profile, partition: event.currentTarget.value || undefined })}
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
                                disabled={!ready || pending}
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
            <div className="openfoam-form-footer">
                <button
                    type="button"
                    className="theia-button secondary"
                    disabled={!!problem || !ready || pending}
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
                    className="theia-button primary"
                    disabled={!!problem || !ready || pending || !canSubmit}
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
                                disabled={pending}
                                options={[
                                    { value: '', label: 'Choose an attempt' },
                                    ...attempts.map((run) => ({
                                        value: run.id,
                                        label: `${run.id.slice(0, 8)} · ${run.remote!.host} · ${run.remote!.mode}`
                                    }))
                                ]}
                                onChange={(value) => {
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
                                    disabled={pending}
                                    options={times.map((value) => ({ value, label: `${value} s` }))}
                                    onChange={setTime}
                                />
                            </NukeFormRow>
                        )}
                    </div>
                    <div className="openfoam-form-footer">
                        <button
                            type="button"
                            className="theia-button secondary"
                            disabled={!target || pending}
                            onClick={() => void invoke('status')}
                        >
                            Refresh remote status
                        </button>
                        {target && !stopped && (
                            <label>
                                <input type="checkbox" checked={follow} onChange={(event) => setFollow(event.currentTarget.checked)} />
                                Follow progress
                            </label>
                        )}
                        {running && (
                            <button
                                type="button"
                                className="theia-button secondary"
                                disabled={pending}
                                onClick={() => void invoke('cancel')}
                            >
                                Cancel remote job
                            </button>
                        )}
                        {choice && (
                            <button
                                type="button"
                                className="theia-button secondary"
                                disabled={pending}
                                onClick={() => void invoke('fetch')}
                            >
                                Download selected time
                            </button>
                        )}
                    </div>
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
}
