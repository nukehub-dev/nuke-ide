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
 * Persistent target-aware Python selection REPL service.
 *
 * Spawns the resolved target interpreter with `python/repl_runner.py` on the
 * framed stdin/stdout protocol, reuses one REPL per owner + target + workspace,
 * serializes execute requests, and fails closed on crashes or protocol errors.
 *
 * @module nuke-python/node
 */

import { ChildProcess, SpawnOptions } from 'child_process';
import * as path from 'path';
import type { PythonTargetRef } from 'nuke-core/lib/common/python-target-protocol';
import { resolvePythonScript } from 'nuke-core/lib/node/utils/script-resolver';
import {
    NUKE_PYTHON_SCHEMA_VERSION,
    PYTHON_TOOL_LIMITS,
    PythonExitEvent,
    PythonOutputEvent,
    PythonReplExecuteRequest,
    PythonReplExecuteResult,
    PythonReplStartRequest,
    PythonReplStartResult,
    PythonStopResult,
    PythonToolError
} from '../common/nuke-python-protocol';
import { FrameDecoder, FrameWriter, isJsonObject } from './framed-python-transport';
import {
    BoundedOutput,
    ChildExitTracker,
    defaultSpawn,
    emitSafely,
    isPathInside,
    makePythonError,
    PythonEventEmitter,
    realpathDirectory,
    signalProcessTree,
    SpawnFunction
} from './python-process-utils';
import { PythonTargetLookup, resolveLaunchOrError } from './python-target-lookup';

export interface PythonReplServiceOptions {
    lookup: PythonTargetLookup;
    spawn?: SpawnFunction;
    platform?: NodeJS.Platform;
    runnerPath?: string;
    shutdownGraceMs?: number;
}

interface PendingExecute {
    requestId: string;
    replId: string;
    source: string;
    settled: boolean;
    result: Promise<PythonReplExecuteResult>;
    resolve: (result: PythonReplExecuteResult) => void;
    done: Promise<void>;
    resolveDone: () => void;
}

interface ReplFinalization {
    exitCode?: number;
    signal?: string;
    error?: PythonToolError;
}

interface ReplRecord {
    key: string;
    primaryId: string;
    ids: Set<string>;
    ownerId: string;
    target: PythonTargetRef;
    child: ChildProcess;
    tracker: ChildExitTracker;
    writer: FrameWriter | undefined;
    decoder: FrameDecoder;
    diagnostics: BoundedOutput;
    emit: PythonEventEmitter | undefined;
    pending: Map<string, PendingExecute>;
    queue: Promise<void>;
    nextRequestSeq: number;
    alive: boolean;
    stopping: boolean;
    finalized: boolean;
    protocolError?: PythonToolError;
    done: Promise<void>;
    resolveDone: () => void;
}

export class PythonReplService {
    private readonly lookup: PythonTargetLookup;
    private readonly spawn: SpawnFunction;
    private readonly platform: NodeJS.Platform;
    private readonly runnerPath: string;
    private readonly shutdownGraceMs: number;
    private readonly replsByKey = new Map<string, ReplRecord>();
    private readonly replsById = new Map<string, ReplRecord>();

    constructor(options: PythonReplServiceOptions);
    constructor(lookup: PythonTargetLookup, options?: Omit<PythonReplServiceOptions, 'lookup'>);
    constructor(optionsOrLookup: PythonReplServiceOptions | PythonTargetLookup, maybeOptions?: Omit<PythonReplServiceOptions, 'lookup'>) {
        const options: PythonReplServiceOptions =
            'lookup' in optionsOrLookup ? optionsOrLookup : { ...(maybeOptions ?? {}), lookup: optionsOrLookup };
        this.lookup = options.lookup;
        this.spawn = options.spawn ?? defaultSpawn;
        this.platform = options.platform ?? process.platform;
        this.runnerPath =
            options.runnerPath ??
            resolvePythonScript({ packageName: 'nuke-python', scriptName: 'repl_runner.py' }) ??
            path.resolve(__dirname, '../../python/repl_runner.py');
        this.shutdownGraceMs = Math.max(1, options.shutdownGraceMs ?? PYTHON_TOOL_LIMITS.shutdownGraceMs);
    }

    async start(ownerId: string, request: PythonReplStartRequest, emit?: PythonEventEmitter): Promise<PythonReplStartResult> {
        if (typeof ownerId !== 'string' || ownerId.length === 0) {
            return { ok: false, error: makePythonError('denied', 'Python REPL owner is missing.') };
        }
        if (!request || typeof request !== 'object') {
            return { ok: false, error: makePythonError('failed', 'Python REPL request is invalid.') };
        }
        if (typeof request.replId !== 'string' || request.replId.length === 0 || request.replId.length > 200) {
            return { ok: false, error: makePythonError('denied', 'Python REPL identifier is invalid.') };
        }
        const resolved = await resolveLaunchOrError(this.lookup, request.targetId, request.targetRevision);
        if (!resolved.ok) {
            return { ok: false, error: resolved.error };
        }
        if (typeof request.cwd !== 'string' || request.cwd.length === 0 || !path.isAbsolute(request.cwd)) {
            return { ok: false, error: makePythonError('denied', 'REPL working directory must be an absolute path.') };
        }
        const cwd = await realpathDirectory(request.cwd);
        if (!cwd) {
            return { ok: false, error: makePythonError('notFound', 'REPL working directory is unavailable.') };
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
            if (!isPathInside(workspaceReal, cwd, true)) {
                return { ok: false, error: makePythonError('denied', 'REPL working directory must be inside the workspace.') };
            }
        }
        const key = [ownerId, resolved.target.id, resolved.target.revision, workspaceReal ?? cwd].join('\u0000');
        const existing = this.replsByKey.get(key);
        if (existing && existing.alive && !existing.stopping && !existing.finalized) {
            existing.ids.add(request.replId);
            this.replsById.set(request.replId, existing);
            if (emit) {
                existing.emit = emit;
            }
            return { ok: true, replId: request.replId, target: resolved.target };
        }
        if (existing && this.replsByKey.get(key) === existing) {
            this.replsByKey.delete(key);
        }

        const spawnOptions: SpawnOptions = {
            cwd,
            env: resolved.launch.environment,
            shell: false,
            detached: this.platform !== 'win32',
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true
        };
        let child: ChildProcess;
        try {
            child = this.spawn(resolved.launch.executable, ['-u', '-I', this.runnerPath, '--cwd', cwd], spawnOptions);
        } catch {
            return { ok: false, error: makePythonError('unavailableTarget', 'Python target could not be started.') };
        }
        let resolveDone!: () => void;
        const done = new Promise<void>((resolve) => {
            resolveDone = resolve;
        });
        const record: ReplRecord = {
            key,
            primaryId: request.replId,
            ids: new Set([request.replId]),
            ownerId,
            target: resolved.target,
            child,
            tracker: new ChildExitTracker(child),
            writer: undefined,
            decoder: new FrameDecoder(),
            diagnostics: undefined as unknown as BoundedOutput,
            emit,
            pending: new Map(),
            queue: Promise.resolve(),
            nextRequestSeq: 0,
            alive: true,
            stopping: false,
            finalized: false,
            done,
            resolveDone
        };
        record.diagnostics = new BoundedOutput(request.replId, 'repl', (event) => emitSafely(record.emit, event));
        if (child.stdin) {
            record.writer = new FrameWriter(child.stdin);
        }
        this.replsByKey.set(key, record);
        this.replsById.set(request.replId, record);

        child.stdout?.on('data', (chunk: Buffer) => {
            if (record.finalized) {
                return;
            }
            let frames: unknown[];
            try {
                frames = record.decoder.push(chunk);
            } catch {
                this.abortRepl(record, makePythonError('transportLost', 'Python REPL protocol failed.'));
                return;
            }
            for (const frame of frames) {
                this.handleFrame(record, frame);
            }
        });
        child.stderr?.on('data', (chunk: Buffer | string) => {
            if (!record.finalized) {
                record.diagnostics.push('stderr', chunk);
            }
        });
        child.once('error', () => {
            this.finalizeRepl(record, {
                error: makePythonError('unavailableTarget', 'Python target could not be started.')
            });
        });
        child.once('close', (code: number | null, signal: NodeJS.Signals | null) => {
            const outcome: ReplFinalization = {};
            if (typeof code === 'number') {
                outcome.exitCode = code;
            }
            if (signal) {
                outcome.signal = signal;
            }
            this.finalizeRepl(record, outcome);
        });

        return { ok: true, replId: request.replId, target: resolved.target };
    }

    async execute(ownerId: string, request: PythonReplExecuteRequest, emit?: PythonEventEmitter): Promise<PythonReplExecuteResult> {
        if (typeof ownerId !== 'string' || ownerId.length === 0) {
            return { ok: false, error: makePythonError('denied', 'Python REPL owner is missing.') };
        }
        if (!request || typeof request !== 'object' || typeof request.replId !== 'string' || request.replId.length === 0) {
            return { ok: false, error: makePythonError('notFound', 'Python REPL is no longer running.') };
        }
        if (typeof request.source !== 'string') {
            return { ok: false, error: makePythonError('failed', 'Python source must be a string.') };
        }
        if (Buffer.byteLength(request.source, 'utf8') > PYTHON_TOOL_LIMITS.maxSourceBytes) {
            return {
                ok: false,
                error: makePythonError(
                    'unsupported',
                    `Python source exceeds the maximum size of ${PYTHON_TOOL_LIMITS.maxSourceBytes} bytes.`
                )
            };
        }
        const record = this.replsById.get(request.replId);
        if (!record) {
            return { ok: false, error: makePythonError('notFound', 'Python REPL is no longer running.') };
        }
        if (record.ownerId !== ownerId) {
            return { ok: false, error: makePythonError('denied', 'Python REPL is not owned by this client.') };
        }
        if (!record.alive || record.stopping || record.finalized) {
            return { ok: false, error: makePythonError('transportLost', 'Python REPL is no longer running.') };
        }
        if (emit) {
            record.emit = emit;
        }
        const requestId = `r${++record.nextRequestSeq}`;
        let resolveResult!: (result: PythonReplExecuteResult) => void;
        const result = new Promise<PythonReplExecuteResult>((resolve) => {
            resolveResult = resolve;
        });
        let resolveDone!: () => void;
        const done = new Promise<void>((resolve) => {
            resolveDone = resolve;
        });
        const pending: PendingExecute = {
            requestId,
            replId: request.replId,
            source: request.source,
            settled: false,
            result,
            resolve: resolveResult,
            done,
            resolveDone
        };
        record.pending.set(requestId, pending);
        const task = record.queue.then(() => this.runExecute(record, pending));
        record.queue = task.catch(() => undefined);
        return result;
    }

    async stop(ownerId: string, id?: string): Promise<PythonStopResult> {
        if (typeof ownerId !== 'string' || ownerId.length === 0) {
            return { ok: false, stopped: [] };
        }
        if (id !== undefined) {
            const record = this.replsById.get(id);
            if (!record || record.ownerId !== ownerId) {
                return { ok: false, stopped: [] };
            }
            await this.terminateRecord(record);
            return { ok: true, stopped: [id] };
        }
        const records = new Set<ReplRecord>();
        for (const record of this.replsByKey.values()) {
            if (record.ownerId === ownerId) {
                records.add(record);
            }
        }
        await Promise.all([...records].map((record) => this.terminateRecord(record)));
        return { ok: true, stopped: [...records].map((record) => record.primaryId) };
    }

    async disposeOwner(ownerId: string): Promise<void> {
        if (typeof ownerId !== 'string' || ownerId.length === 0) {
            return;
        }
        await this.stop(ownerId);
    }

    private runExecute(record: ReplRecord, pending: PendingExecute): Promise<void> {
        if (pending.settled) {
            return Promise.resolve();
        }
        if (!record.alive || record.stopping || record.finalized) {
            this.settlePending(
                record,
                pending,
                { ok: false, error: makePythonError('transportLost', 'Python REPL is no longer running.') },
                false
            );
            return Promise.resolve();
        }
        if (!record.writer) {
            this.settlePending(
                record,
                pending,
                { ok: false, error: makePythonError('transportLost', 'Python REPL is unavailable.') },
                false
            );
            return Promise.resolve();
        }
        try {
            record.writer.writeFrame({
                v: NUKE_PYTHON_SCHEMA_VERSION,
                id: pending.requestId,
                kind: 'execute',
                payload: { source: pending.source }
            });
        } catch {
            const error = makePythonError('transportLost', 'Python REPL connection was lost.');
            this.abortRepl(record, error);
            return Promise.resolve();
        }
        return pending.done;
    }

    private handleFrame(record: ReplRecord, raw: unknown): void {
        if (record.finalized) {
            return;
        }
        if (!isJsonObject(raw)) {
            this.abortRepl(record, makePythonError('transportLost', 'Python REPL protocol frame is invalid.'));
            return;
        }
        if (raw.v !== NUKE_PYTHON_SCHEMA_VERSION) {
            this.abortRepl(record, makePythonError('unsupported', 'Unsupported Python REPL protocol version.'));
            return;
        }
        const kind = raw.kind;
        if (kind === 'output') {
            const frameId = typeof raw.id === 'string' ? raw.id : undefined;
            const stream = raw.stream;
            const text = raw.text;
            if (typeof text !== 'string' || (stream !== 'stdout' && stream !== 'stderr' && stream !== 'system')) {
                return;
            }
            const pending = frameId ? record.pending.get(frameId) : undefined;
            const eventId = pending ? pending.replId : record.primaryId;
            const event: PythonOutputEvent = {
                schema: NUKE_PYTHON_SCHEMA_VERSION,
                id: eventId,
                kind: 'repl',
                stream,
                text
            };
            emitSafely(record.emit, event);
            return;
        }
        if (kind === 'result') {
            const frameId = typeof raw.id === 'string' ? raw.id : '';
            const pending = frameId ? record.pending.get(frameId) : undefined;
            if (!pending) {
                return;
            }
            if (raw.ok === true) {
                this.settlePending(record, pending, { ok: true }, true);
                return;
            }
            const rawError = isJsonObject(raw.error) ? raw.error : {};
            const errorName = typeof rawError.name === 'string' ? rawError.name : '';
            const errorMessage = typeof rawError.message === 'string' ? rawError.message : '';
            const traceback = typeof rawError.traceback === 'string' ? rawError.traceback : '';
            if (traceback.length > 0) {
                const text = traceback.endsWith('\n') ? traceback : `${traceback}\n`;
                emitSafely(record.emit, {
                    schema: NUKE_PYTHON_SCHEMA_VERSION,
                    id: pending.replId,
                    kind: 'repl',
                    stream: 'stderr',
                    text
                } satisfies PythonOutputEvent);
            }
            const message =
                errorName && errorMessage ? `${errorName}: ${errorMessage}` : errorMessage || errorName || 'Python selection failed.';
            this.settlePending(record, pending, { ok: false, error: makePythonError('failed', message) }, true);
            return;
        }
    }

    private settlePending(record: ReplRecord, pending: PendingExecute, result: PythonReplExecuteResult, removeFromMap: boolean): void {
        if (pending.settled) {
            return;
        }
        pending.settled = true;
        if (removeFromMap && record.pending.get(pending.requestId) === pending) {
            record.pending.delete(pending.requestId);
        }
        pending.resolve(result);
        pending.resolveDone();
    }

    private failAllPending(record: ReplRecord, error: PythonToolError): void {
        const pending = [...record.pending.values()];
        record.pending.clear();
        for (const entry of pending) {
            this.settlePending(record, entry, { ok: false, error }, false);
        }
    }

    private abortRepl(record: ReplRecord, error: PythonToolError): void {
        if (record.finalized) {
            return;
        }
        record.protocolError = error;
        record.alive = false;
        this.failAllPending(record, error);
        if (record.child) {
            signalProcessTree(record.child, 'SIGKILL', this.platform);
        }
        this.finalizeRepl(record, { error });
    }

    private finalizeRepl(record: ReplRecord, outcome: ReplFinalization): void {
        if (record.finalized) {
            return;
        }
        record.finalized = true;
        record.alive = false;
        record.tracker.markExited();
        const failure =
            outcome.error ??
            record.protocolError ??
            (record.stopping ? undefined : makePythonError('transportLost', 'Python REPL exited unexpectedly.'));
        const pendingError = failure ?? makePythonError('transportLost', 'Python REPL was stopped.');
        this.failAllPending(record, pendingError);
        record.diagnostics.finish();
        const event: PythonExitEvent = {
            schema: NUKE_PYTHON_SCHEMA_VERSION,
            id: record.primaryId,
            kind: 'repl'
        };
        if (outcome.exitCode !== undefined) {
            event.exitCode = outcome.exitCode;
        }
        if (outcome.signal !== undefined) {
            event.signal = outcome.signal;
        }
        if (failure !== undefined) {
            event.error = failure;
        }
        emitSafely(record.emit, event);
        if (this.replsByKey.get(record.key) === record) {
            this.replsByKey.delete(record.key);
        }
        for (const id of record.ids) {
            if (this.replsById.get(id) === record) {
                this.replsById.delete(id);
            }
        }
        record.decoder.reset();
        record.resolveDone();
    }

    private async terminateRecord(record: ReplRecord): Promise<void> {
        if (!record.finalized) {
            record.stopping = true;
            record.alive = false;
            this.failAllPending(record, makePythonError('transportLost', 'Python REPL was stopped.'));
            if (record.writer && !record.tracker.exited) {
                try {
                    record.writer.writeFrame({
                        v: NUKE_PYTHON_SCHEMA_VERSION,
                        id: `shutdown-${++record.nextRequestSeq}`,
                        kind: 'shutdown'
                    });
                } catch {
                    // Process may already be gone; continue with signals.
                }
            }
            if (!record.tracker.exited) {
                const graceful = await record.tracker.wait(this.shutdownGraceMs);
                if (!graceful) {
                    signalProcessTree(record.child, 'SIGTERM', this.platform);
                    const termWait = Math.max(50, Math.min(1000, Math.floor(this.shutdownGraceMs / 2)));
                    const exited = await record.tracker.wait(termWait);
                    if (!exited) {
                        signalProcessTree(record.child, 'SIGKILL', this.platform);
                        const killed = await record.tracker.wait(1000);
                        if (!killed) {
                            this.finalizeRepl(record, { signal: 'SIGKILL' });
                        }
                    }
                }
            }
        }
        await record.done;
    }
}
