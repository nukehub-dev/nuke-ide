// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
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
 * Target-aware Python file runner.
 *
 * Resolves the exact Core target, validates the script/working directory
 * against an optional workspace root, spawns the target interpreter with a
 * structured argv and shell disabled, streams bounded stdout/stderr, and
 * terminates only owned process groups on stop/dispose.
 *
 * @module nuke-python/node
 */

import { ChildProcess, SpawnOptions } from 'child_process';
import { randomUUID } from 'crypto';
import * as path from 'path';
import {
    NUKE_PYTHON_SCHEMA_VERSION,
    PYTHON_TOOL_LIMITS,
    PythonExitEvent,
    PythonRunRequest,
    PythonRunStart,
    PythonStopResult,
    PythonToolError
} from '../common/nuke-python-protocol';
import {
    BoundedOutput,
    ChildExitTracker,
    defaultSpawn,
    emitSafely,
    isPathInside,
    makePythonError,
    PythonEventEmitter,
    realpathDirectory,
    realpathFile,
    signalProcessTree,
    SpawnFunction
} from './python-process-utils';
import { PythonTargetLookup, resolveLaunchOrError } from './python-target-lookup';

export interface PythonRunServiceOptions {
    lookup: PythonTargetLookup;
    spawn?: SpawnFunction;
    platform?: NodeJS.Platform;
    shutdownGraceMs?: number;
}

interface RunRecord {
    id: string;
    ownerId: string;
    child: ChildProcess;
    tracker: ChildExitTracker;
    output: BoundedOutput;
    emit: PythonEventEmitter;
    finalized: boolean;
    stopRequested: boolean;
    done: Promise<void>;
    resolveDone: () => void;
}

interface RunFinalization {
    exitCode?: number;
    signal?: string;
    error?: PythonToolError;
}

export class PythonRunService {
    private readonly lookup: PythonTargetLookup;
    private readonly spawn: SpawnFunction;
    private readonly platform: NodeJS.Platform;
    private readonly shutdownGraceMs: number;
    private readonly runs = new Map<string, RunRecord>();
    private readonly ownerRuns = new Map<string, Set<string>>();

    constructor(options: PythonRunServiceOptions);
    constructor(lookup: PythonTargetLookup, options?: Omit<PythonRunServiceOptions, 'lookup'>);
    constructor(optionsOrLookup: PythonRunServiceOptions | PythonTargetLookup, maybeOptions?: Omit<PythonRunServiceOptions, 'lookup'>) {
        const options: PythonRunServiceOptions =
            'lookup' in optionsOrLookup ? optionsOrLookup : { ...(maybeOptions ?? {}), lookup: optionsOrLookup };
        this.lookup = options.lookup;
        this.spawn = options.spawn ?? defaultSpawn;
        this.platform = options.platform ?? process.platform;
        this.shutdownGraceMs = Math.max(1, options.shutdownGraceMs ?? PYTHON_TOOL_LIMITS.shutdownGraceMs);
    }

    async run(ownerId: string, request: PythonRunRequest, emit: PythonEventEmitter): Promise<PythonRunStart> {
        if (typeof ownerId !== 'string' || ownerId.length === 0) {
            return { ok: false, error: makePythonError('denied', 'Python run owner is missing.') };
        }
        if (!request || typeof request !== 'object') {
            return { ok: false, error: makePythonError('failed', 'Python run request is invalid.') };
        }
        const resolved = await resolveLaunchOrError(this.lookup, request.targetId, request.targetRevision);
        if (!resolved.ok) {
            return { ok: false, error: resolved.error };
        }
        const scriptPath = typeof request.scriptPath === 'string' ? request.scriptPath : '';
        if (!scriptPath || !path.isAbsolute(scriptPath)) {
            return { ok: false, error: makePythonError('denied', 'Python script path must be absolute.') };
        }
        const realScript = await realpathFile(scriptPath);
        if (!realScript) {
            return { ok: false, error: makePythonError('notFound', 'Python script file is unavailable.') };
        }

        let workspaceReal: string | undefined;
        if (request.workspaceRoot !== undefined) {
            if (typeof request.workspaceRoot !== 'string' || !path.isAbsolute(request.workspaceRoot)) {
                return { ok: false, error: makePythonError('denied', 'Workspace root must be an absolute path.') };
            }
            workspaceReal = await realpathDirectory(request.workspaceRoot);
            if (!workspaceReal) {
                return { ok: false, error: makePythonError('denied', 'Workspace root is unavailable.') };
            }
            if (!isPathInside(workspaceReal, realScript)) {
                return { ok: false, error: makePythonError('denied', 'Python script must be inside the workspace.') };
            }
        }

        const rawCwd = typeof request.cwd === 'string' && request.cwd.length > 0 ? request.cwd : path.dirname(scriptPath);
        if (!path.isAbsolute(rawCwd)) {
            return { ok: false, error: makePythonError('denied', 'Working directory must be an absolute path.') };
        }
        const cwd = await realpathDirectory(rawCwd);
        if (!cwd) {
            return { ok: false, error: makePythonError('notFound', 'Working directory is unavailable.') };
        }
        if (workspaceReal && !isPathInside(workspaceReal, cwd, true)) {
            return { ok: false, error: makePythonError('denied', 'Working directory must be inside the workspace.') };
        }

        let args: string[] = [];
        if (request.args !== undefined && request.args !== null) {
            if (!Array.isArray(request.args) || request.args.some((arg) => typeof arg !== 'string')) {
                return { ok: false, error: makePythonError('failed', 'Python arguments must be an array of strings.') };
            }
            args = request.args.slice();
        }

        const runId = randomUUID();
        const environment = resolved.launch.environment;
        const spawnOptions: SpawnOptions = {
            cwd,
            env: environment,
            shell: false,
            detached: this.platform !== 'win32',
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true
        };
        let child: ChildProcess;
        try {
            child = this.spawn(resolved.launch.executable, ['-u', realScript, ...args], spawnOptions);
        } catch {
            return {
                ok: false,
                error: makePythonError('unavailableTarget', 'Python target could not be started.')
            };
        }

        let resolveDone!: () => void;
        const done = new Promise<void>((resolve) => {
            resolveDone = resolve;
        });
        const record: RunRecord = {
            id: runId,
            ownerId,
            child,
            tracker: new ChildExitTracker(child),
            output: new BoundedOutput(runId, 'file', emit),
            emit,
            finalized: false,
            stopRequested: false,
            done,
            resolveDone
        };
        this.runs.set(runId, record);
        let owned = this.ownerRuns.get(ownerId);
        if (!owned) {
            owned = new Set();
            this.ownerRuns.set(ownerId, owned);
        }
        owned.add(runId);

        child.stdout?.on('data', (chunk: Buffer | string) => record.output.push('stdout', chunk));
        child.stderr?.on('data', (chunk: Buffer | string) => record.output.push('stderr', chunk));
        child.once('error', () => {
            this.finalizeRun(record, {
                error: makePythonError('unavailableTarget', 'Python target could not be started.')
            });
        });
        child.once('close', (code: number | null, signal: NodeJS.Signals | null) => {
            const outcome: RunFinalization = {};
            if (typeof code === 'number') {
                outcome.exitCode = code;
            }
            if (signal) {
                outcome.signal = signal;
                const oomHint = signal === 'SIGKILL' ? ' (possible out-of-memory kill)' : '';
                outcome.error = makePythonError('failed', `Process was killed by ${signal}${oomHint}.`);
            }
            this.finalizeRun(record, outcome);
        });

        return { ok: true, runId };
    }

    async stop(ownerId: string, id?: string): Promise<PythonStopResult> {
        if (typeof ownerId !== 'string' || ownerId.length === 0) {
            return { ok: false, stopped: [] };
        }
        if (id !== undefined) {
            const record = this.runs.get(id);
            if (!record || record.ownerId !== ownerId) {
                return { ok: false, stopped: [] };
            }
            await this.terminateRecord(record);
            return { ok: true, stopped: [id] };
        }
        const owned = this.ownerRuns.get(ownerId);
        if (!owned || owned.size === 0) {
            return { ok: true, stopped: [] };
        }
        const records = [...owned]
            .map((runId) => this.runs.get(runId))
            .filter((record): record is RunRecord => record !== undefined && record.ownerId === ownerId);
        await Promise.all(records.map((record) => this.terminateRecord(record)));
        return { ok: true, stopped: records.map((record) => record.id) };
    }

    async disposeOwner(ownerId: string): Promise<void> {
        if (typeof ownerId !== 'string' || ownerId.length === 0) {
            return;
        }
        await this.stop(ownerId);
        this.ownerRuns.delete(ownerId);
    }

    private finalizeRun(record: RunRecord, outcome: RunFinalization): void {
        if (record.finalized) {
            return;
        }
        record.finalized = true;
        record.tracker.markExited();
        record.output.finish();
        const event: PythonExitEvent = {
            schema: NUKE_PYTHON_SCHEMA_VERSION,
            id: record.id,
            kind: 'file'
        };
        if (outcome.exitCode !== undefined) {
            event.exitCode = outcome.exitCode;
        }
        if (outcome.signal !== undefined) {
            event.signal = outcome.signal;
        }
        if (outcome.error !== undefined) {
            event.error = outcome.error;
        }
        emitSafely(record.emit, event);
        this.runs.delete(record.id);
        const owned = this.ownerRuns.get(record.ownerId);
        if (owned) {
            owned.delete(record.id);
            if (owned.size === 0) {
                this.ownerRuns.delete(record.ownerId);
            }
        }
        record.resolveDone();
    }

    private async terminateRecord(record: RunRecord): Promise<void> {
        record.stopRequested = true;
        if (!record.finalized && !record.tracker.exited) {
            signalProcessTree(record.child, 'SIGTERM', this.platform);
            const exited = await record.tracker.wait(this.shutdownGraceMs);
            if (!exited) {
                signalProcessTree(record.child, 'SIGKILL', this.platform);
                const killed = await record.tracker.wait(1000);
                if (!killed) {
                    this.finalizeRun(record, { signal: 'SIGKILL' });
                }
            }
        }
        await record.done;
    }
}
