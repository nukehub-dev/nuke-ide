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

import { ChildProcess, spawn, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import type { PythonTargetResolution } from 'nuke-core/lib/common/python-target-protocol';
import { NUKE_PYTHON_DEBUG_TYPE, NukePythonDebugAdapterContribution, NukePythonDebugTargetLookup } from './nuke-python-debug-adapter';

const TARGET = {
    id: 'target-debug',
    kind: 'venv' as const,
    displayName: 'Debug venv',
    displayPath: '/workspace/.venv/bin/python',
    revision: 'rev-debug'
};

function findPythonWithDebugpy(): string | undefined {
    const candidates = [process.env.NUKE_TEST_PYTHON, 'python3', 'python'].filter((candidate): candidate is string => Boolean(candidate));
    for (const candidate of candidates) {
        const probe = spawnSync(candidate, ['-c', 'import debugpy, sys; print(sys.executable)'], { encoding: 'utf8' });
        if (probe.status === 0) {
            const resolved = probe.stdout.trim();
            return resolved.length > 0 ? resolved : candidate;
        }
    }
    return undefined;
}

const PYTHON = findPythonWithDebugpy();
const runnableIt = PYTHON ? it : it.skip;
const tempDirs: string[] = [];

function makeTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-python-debug-'));
    tempDirs.push(dir);
    return dir;
}

function makeLookup(overrides: { resolution?: PythonTargetResolution; listed?: unknown } = {}): NukePythonDebugTargetLookup {
    const executable = PYTHON ?? '/workspace/.venv/bin/python';
    const resolution: PythonTargetResolution = overrides.resolution ?? {
        target: TARGET,
        launch: {
            targetId: TARGET.id,
            revision: TARGET.revision,
            executable,
            kind: 'venv',
            envPath: '/workspace/.venv',
            cwdPolicy: 'document',
            environment: {
                PATH: `/workspace/.venv/bin${path.delimiter}${process.env.PATH ?? ''}`,
                VIRTUAL_ENV: '/workspace/.venv',
                SECRET_TOKEN: 'should-not-be-forwarded'
            }
        }
    };
    return {
        listTargets: async () =>
            (overrides.listed as never) ?? {
                targets: [TARGET],
                selectedTargetId: TARGET.id
            },
        resolveTarget: async () => resolution,
        resolveExactTarget: async () => resolution
    };
}

afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

async function writeProgram(): Promise<{ dir: string; program: string }> {
    const dir = makeTempDir();
    const program = path.join(dir, 'debug_me.py');
    await fs.promises.writeFile(
        program,
        ['def add(a, b):', '    result = a + b', '    return result', '', 'print("sum", add(2, 3))', ''].join('\n'),
        'utf8'
    );
    return { dir, program };
}

describe('NukePythonDebugAdapterContribution', () => {
    it('resolves the backend target executable and overwrites any frontend python path', async () => {
        const { dir, program } = await writeProgram();
        const contribution = new NukePythonDebugAdapterContribution(makeLookup());
        const resolved = await contribution.resolveDebugConfigurationWithSubstitutedVariables({
            type: NUKE_PYTHON_DEBUG_TYPE,
            request: 'launch',
            name: 'Debug file',
            program,
            args: ['--flag', 'two words'],
            cwd: dir,
            targetId: TARGET.id,
            targetRevision: TARGET.revision,
            python: '/attacker/python',
            justMyCode: true
        });
        expect(resolved.python).toBe(PYTHON ?? '/workspace/.venv/bin/python');
        expect(resolved.program).toBe(path.resolve(program));
        expect(resolved.cwd).toBe(path.resolve(dir));
        expect(resolved.args).toEqual(['--flag', 'two words']);
        expect(resolved.console).toBe('internalConsole');
        expect(resolved.justMyCode).toBe(true);
        expect((resolved.env as Record<string, unknown>).VIRTUAL_ENV).toBe('/workspace/.venv');
        expect((resolved.env as Record<string, unknown>).SECRET_TOKEN).toBeUndefined();
        expect(await contribution.provideDebugAdapterExecutable(resolved)).toEqual({
            command: PYTHON ?? '/workspace/.venv/bin/python',
            args: ['-Xfrozen_modules=off', '-m', 'debugpy.adapter']
        });
    });

    it('validates program, args, target and reports missing configuration clearly', async () => {
        const { dir, program } = await writeProgram();
        const contribution = new NukePythonDebugAdapterContribution(makeLookup());
        await expect(
            contribution.resolveDebugConfigurationWithSubstitutedVariables({
                type: NUKE_PYTHON_DEBUG_TYPE,
                request: 'launch',
                name: 'Missing program',
                targetId: TARGET.id,
                targetRevision: TARGET.revision
            })
        ).rejects.toThrow(/requires "program"/);
        await expect(
            contribution.resolveDebugConfigurationWithSubstitutedVariables({
                type: NUKE_PYTHON_DEBUG_TYPE,
                request: 'launch',
                name: 'Relative',
                program: 'debug_me.py',
                targetId: TARGET.id,
                targetRevision: TARGET.revision
            })
        ).rejects.toThrow(/absolute path/);
        await expect(
            contribution.resolveDebugConfigurationWithSubstitutedVariables({
                type: NUKE_PYTHON_DEBUG_TYPE,
                request: 'launch',
                name: 'Bad args',
                program,
                cwd: dir,
                args: 'not-an-array',
                targetId: TARGET.id,
                targetRevision: TARGET.revision
            })
        ).rejects.toThrow(/array of strings/);

        const stale = new NukePythonDebugAdapterContribution(
            makeLookup({
                resolution: { error: 'staleTarget', message: '/secret/path changed' }
            })
        );
        await expect(
            stale.provideDebugAdapterExecutable({
                type: NUKE_PYTHON_DEBUG_TYPE,
                request: 'launch',
                name: 'Stale',
                program,
                targetId: TARGET.id,
                targetRevision: TARGET.revision
            })
        ).rejects.toThrow(/changed/i);
        const noSelection = new NukePythonDebugAdapterContribution(makeLookup({ listed: { targets: [] } }));
        await expect(
            noSelection.provideDebugAdapterExecutable({
                type: NUKE_PYTHON_DEBUG_TYPE,
                request: 'launch',
                name: 'No target',
                program
            })
        ).rejects.toThrow(/No Python environment is selected/);
    });

    runnableIt(
        'starts a real debugpy stdio adapter, stops at a breakpoint and maps target config',
        async () => {
            const { dir, program } = await writeProgram();
            const contribution = new NukePythonDebugAdapterContribution(makeLookup());
            const configuration = await contribution.resolveDebugConfigurationWithSubstitutedVariables({
                type: NUKE_PYTHON_DEBUG_TYPE,
                request: 'launch',
                name: 'Nuke Python debug smoke',
                program,
                cwd: dir,
                targetId: TARGET.id,
                targetRevision: TARGET.revision,
                justMyCode: true
            });
            const executable = await contribution.provideDebugAdapterExecutable(configuration);
            if (!('command' in executable)) {
                throw new Error('Expected spawned debug adapter');
            }
            const adapter = new TestDapClient(spawn(executable.command, executable.args ?? [], { stdio: ['pipe', 'pipe', 'pipe'] }));
            try {
                const initialize = await adapter.request(
                    'initialize',
                    {
                        adapterID: NUKE_PYTHON_DEBUG_TYPE,
                        clientID: 'nuke-test',
                        linesStartAt1: true,
                        columnsStartAt1: true,
                        pathFormat: 'path'
                    },
                    15_000
                );
                expect(initialize.body?.supportsConfigurationDoneRequest).toBe(true);
                const initialized = adapter.waitForEvent('initialized', 15_000);
                const launchPromise = adapter.request(
                    'launch',
                    {
                        type: configuration.type,
                        name: configuration.name,
                        request: configuration.request,
                        program: configuration.program,
                        args: configuration.args,
                        cwd: configuration.cwd,
                        python: configuration.python,
                        justMyCode: configuration.justMyCode,
                        console: configuration.console,
                        env: configuration.env,
                        targetId: configuration.targetId,
                        targetRevision: configuration.targetRevision
                    },
                    20_000
                );
                await initialized;
                const breakpoints = await adapter.request(
                    'setBreakpoints',
                    {
                        source: { path: program },
                        breakpoints: [{ line: 3 }]
                    },
                    15_000
                );
                expect(breakpoints.body?.breakpoints?.[0]?.verified).toBe(true);
                await adapter.request('configurationDone', {}, 15_000);
                const stopped = await adapter.waitForEvent('stopped', 20_000);
                expect(String(stopped.body?.reason ?? '')).toBeTruthy();
                const stack = await adapter.request('stackTrace', { threadId: stopped.body.threadId }, 15_000);
                expect(stack.body?.stackFrames?.[0]?.line).toBe(3);
                expect(path.resolve(String(stack.body?.stackFrames?.[0]?.source?.path ?? ''))).toBe(path.resolve(program));
                const terminated = adapter.waitForEvent('terminated', 15_000);
                await adapter.request('continue', { threadId: stopped.body.threadId }, 15_000);
                await launchPromise;
                await terminated;
                expect(adapter.outputs.join('')).toContain('sum 5');
            } finally {
                await adapter.dispose();
            }
        },
        60_000
    );
});

interface DapMessage {
    type: string;
    seq?: number;
    request_seq?: number;
    success?: boolean;
    command?: string;
    event?: string;
    body?: any;
}

class TestDapClient {
    private readonly child: ChildProcess;
    private readonly pending = new Map<number, { resolve: (value: DapMessage) => void; reject: (error: Error) => void }>();
    private readonly eventWaiters: {
        event: string;
        resolve: (value: DapMessage) => void;
        timer: NodeJS.Timeout;
    }[] = [];
    private readonly events: DapMessage[] = [];
    readonly outputs: string[] = [];
    private nextSeq = 1;
    private buffer = Buffer.alloc(0);
    private stderr = '';

    constructor(child: ChildProcess) {
        this.child = child;
        child.stdout?.on('data', (chunk: Buffer) => this.onData(chunk));
        child.stderr?.on('data', (chunk: Buffer) => {
            this.stderr += chunk.toString('utf8');
        });
        child.once('exit', () => {
            for (const entry of this.pending.values()) {
                entry.reject(new Error(`Debug adapter exited: ${this.stderr.slice(-500)}`));
            }
            this.pending.clear();
        });
    }

    request(command: string, args: Record<string, unknown>, timeoutMs: number): Promise<DapMessage> {
        const seq = this.nextSeq++;
        const promise = new Promise<DapMessage>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(seq);
                reject(new Error(`Timed out waiting for DAP response to ${command}. stderr: ${this.stderr.slice(-500)}`));
            }, timeoutMs);
            this.pending.set(seq, {
                resolve: (value) => {
                    clearTimeout(timer);
                    resolve(value);
                },
                reject: (error) => {
                    clearTimeout(timer);
                    reject(error);
                }
            });
        });
        this.send({ seq, type: 'request', command, arguments: args });
        return promise;
    }

    waitForEvent(event: string, timeoutMs: number): Promise<DapMessage> {
        const existing = this.events.find((candidate) => candidate.event === event);
        if (existing) {
            this.events.splice(this.events.indexOf(existing), 1);
            return Promise.resolve(existing);
        }
        return new Promise<DapMessage>((resolve, reject) => {
            const timer = setTimeout(() => {
                const index = this.eventWaiters.findIndex((entry) => entry.resolve === resolve);
                if (index >= 0) {
                    this.eventWaiters.splice(index, 1);
                }
                reject(new Error(`Timed out waiting for DAP event ${event}. stderr: ${this.stderr.slice(-500)}`));
            }, timeoutMs);
            this.eventWaiters.push({ event, resolve, timer });
        });
    }

    async dispose(): Promise<void> {
        if (this.child.exitCode === null && this.child.signalCode === null) {
            try {
                await this.request('disconnect', { terminateDebuggee: true }, 2_000).catch(() => undefined);
            } finally {
                this.child.kill('SIGTERM');
                const exited = new Promise<void>((resolve) => this.child.once('exit', () => resolve()));
                const timer = setTimeout(() => {
                    if (this.child.exitCode === null && this.child.signalCode === null) {
                        this.child.kill('SIGKILL');
                    }
                }, 1_000);
                await Promise.race([exited, new Promise<void>((resolve) => setTimeout(resolve, 2_000))]);
                clearTimeout(timer);
            }
        }
        for (const waiter of this.eventWaiters.splice(0)) {
            clearTimeout(waiter.timer);
        }
    }

    private send(message: Record<string, unknown>): void {
        const payload = Buffer.from(JSON.stringify(message), 'utf8');
        this.child.stdin?.write(`Content-Length: ${payload.length}\r\n\r\n`);
        this.child.stdin?.write(payload);
    }

    private onData(chunk: Buffer): void {
        this.buffer = Buffer.concat([this.buffer, chunk]);
        for (;;) {
            const headerEnd = this.buffer.indexOf('\r\n\r\n');
            if (headerEnd < 0) {
                return;
            }
            const header = this.buffer.slice(0, headerEnd).toString('utf8');
            const match = /Content-Length:\s*(\d+)/i.exec(header);
            if (!match) {
                this.buffer = this.buffer.slice(headerEnd + 4);
                continue;
            }
            const length = Number(match[1]);
            const start = headerEnd + 4;
            if (this.buffer.length < start + length) {
                return;
            }
            const payload = this.buffer.slice(start, start + length).toString('utf8');
            this.buffer = this.buffer.slice(start + length);
            let message: DapMessage;
            try {
                message = JSON.parse(payload) as DapMessage;
            } catch {
                continue;
            }
            this.dispatch(message);
        }
    }

    private dispatch(message: DapMessage): void {
        if (message.type === 'response' && typeof message.request_seq === 'number') {
            const pending = this.pending.get(message.request_seq);
            if (pending) {
                this.pending.delete(message.request_seq);
                if (message.success === false) {
                    pending.reject(
                        new Error(
                            `DAP ${message.command ?? 'request'} failed: ${JSON.stringify((message as { message?: unknown }).message ?? '')}`
                        )
                    );
                } else {
                    pending.resolve(message);
                }
            }
            return;
        }
        if (message.type === 'event' && typeof message.event === 'string') {
            if (message.event === 'output' && typeof message.body?.output === 'string') {
                this.outputs.push(message.body.output);
            }
            const waiterIndex = this.eventWaiters.findIndex((entry) => entry.event === message.event);
            if (waiterIndex >= 0) {
                const waiter = this.eventWaiters.splice(waiterIndex, 1)[0];
                clearTimeout(waiter.timer);
                waiter.resolve(message);
            } else {
                this.events.push(message);
            }
        }
    }
}
