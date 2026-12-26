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

import { spawn as nodeSpawn, spawnSync, ChildProcess, SpawnOptions } from 'child_process';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PassThrough } from 'stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PythonTargetResolution } from 'nuke-core/lib/common/python-target-protocol';
import {
    NUKE_PYTHON_SCHEMA_VERSION,
    PYTHON_TOOL_LIMITS,
    PythonExitEvent,
    PythonOutputEvent,
    PythonReplExecuteResult,
    PythonReplStartRequest
} from '../common/nuke-python-protocol';
import { encodeFrame } from './framed-python-transport';
import { PythonReplService } from './python-repl-service';
import { PythonTargetLookup } from './python-target-lookup';

function findPython(): string | undefined {
    const candidates = [process.env.NUKE_TEST_PYTHON, 'python3', 'python'].filter((candidate): candidate is string => Boolean(candidate));
    for (const candidate of candidates) {
        const probe = spawnSync(candidate, ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' });
        if (probe.status === 0) {
            const resolved = probe.stdout.trim();
            return resolved.length > 0 ? resolved : candidate;
        }
    }
    return undefined;
}

const PYTHON = findPython();
const runnableIt = PYTHON ? it : it.skip;

function createLookup(
    executable: string,
    overrides?: { error?: 'staleTarget' | 'unavailableTarget'; environment?: Record<string, string> }
): PythonTargetLookup {
    const targetId = 'py-target';
    const revision = 'rev-1';
    const resolution: PythonTargetResolution = overrides?.error
        ? {
              error: overrides.error,
              message:
                  overrides.error === 'staleTarget' ? 'Python target changed since it was selected.' : 'Python target is not available.'
          }
        : {
              target: { id: targetId, kind: 'venv', displayName: 'Test Python', revision },
              launch: {
                  targetId,
                  revision,
                  executable,
                  kind: 'venv',
                  cwdPolicy: 'document',
                  environment: overrides?.environment ?? { PATH: process.env.PATH ?? '' }
              }
          };
    return { resolveExactTarget: vi.fn(async () => resolution) };
}

function startRequest(overrides: Partial<PythonReplStartRequest> = {}): PythonReplStartRequest {
    return {
        targetId: 'py-target',
        targetRevision: 'rev-1',
        replId: 'repl-1',
        cwd: '',
        ...overrides
    };
}

function isExitEvent(event: PythonOutputEvent | PythonExitEvent): event is PythonExitEvent {
    return !('stream' in event);
}

function outputText(events: (PythonOutputEvent | PythonExitEvent)[], stream: 'stdout' | 'stderr'): string {
    return events
        .filter((event): event is PythonOutputEvent => 'stream' in event && event.stream === stream)
        .map((event) => event.text)
        .join('');
}

function withTimeout<T>(promise: Promise<T>, ms = 15_000): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('test timed out')), ms);
        promise.then(
            (value) => {
                clearTimeout(timer);
                resolve(value);
            },
            (error) => {
                clearTimeout(timer);
                reject(error);
            }
        );
    });
}

async function waitForExitEvent(
    events: (PythonOutputEvent | PythonExitEvent)[],
    predicate?: (event: PythonExitEvent) => boolean
): Promise<PythonExitEvent> {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
        const exit = events.find((event): event is PythonExitEvent => isExitEvent(event) && (!predicate || predicate(event)));
        if (exit) {
            return exit;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('timed out waiting for REPL exit event');
}

const tempDirs: string[] = [];

function tempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-python-repl-test-'));
    tempDirs.push(dir);
    return dir;
}

afterEach(() => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop();
        if (dir) {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    }
});

describe('PythonReplService', () => {
    runnableIt('persists state, streams output, displays expressions, and survives exceptions', async () => {
        const dir = tempDir();
        const lookup = createLookup(PYTHON as string);
        const service = new PythonReplService({ lookup, shutdownGraceMs: 500 });
        const events: (PythonOutputEvent | PythonExitEvent)[] = [];
        const emit = (event: PythonOutputEvent | PythonExitEvent): void => {
            events.push(event);
        };
        try {
            const started = await service.start('owner', startRequest({ cwd: dir, workspaceRoot: dir }), emit);
            expect(started.ok).toBe(true);
            expect(started.replId).toBe('repl-1');
            expect(started.target?.id).toBe('py-target');

            events.length = 0;
            const first = await service.execute('owner', { replId: 'repl-1', source: "x = 21\nprint('hello')" }, emit);
            expect(first).toEqual({ ok: true });
            expect(outputText(events, 'stdout')).toBe('hello\n');
            expect(
                events
                    .filter((event): event is PythonOutputEvent => 'stream' in event)
                    .every((event) => event.id === 'repl-1' && event.kind === 'repl' && event.schema === NUKE_PYTHON_SCHEMA_VERSION)
            ).toBe(true);

            events.length = 0;
            const displayed = await service.execute('owner', { replId: 'repl-1', source: 'x * 2' }, emit);
            expect(displayed.ok).toBe(true);
            expect(outputText(events, 'stdout')).toBe('42\n');

            events.length = 0;
            const multiline = await service.execute(
                'owner',
                { replId: 'repl-1', source: 'def add(a, b):\n    return a + b\n\nadd(3, 4)' },
                emit
            );
            expect(multiline.ok).toBe(true);
            expect(outputText(events, 'stdout')).toBe('7\n');

            events.length = 0;
            const printVar = await service.execute('owner', { replId: 'repl-1', source: "print(f'x={x}')" }, emit);
            expect(printVar.ok).toBe(true);
            expect(outputText(events, 'stdout')).toBe('x=21\n');

            events.length = 0;
            const failed = await service.execute('owner', { replId: 'repl-1', source: "raise RuntimeError('boom')" }, emit);
            expect(failed.ok).toBe(false);
            expect(failed.error?.code).toBe('failed');
            expect(failed.error?.message).toContain('RuntimeError');
            expect(failed.error?.message).toContain('boom');
            const stderr = outputText(events, 'stderr');
            expect(stderr).toContain('<selection>');
            expect(stderr).toContain('RuntimeError: boom');
            expect(events.some(isExitEvent)).toBe(false);

            events.length = 0;
            const syntax = await service.execute('owner', { replId: 'repl-1', source: 'def broken(:\n    pass' }, emit);
            expect(syntax.ok).toBe(false);
            expect(outputText(events, 'stderr')).toContain('SyntaxError');

            events.length = 0;
            const alive = await service.execute('owner', { replId: 'repl-1', source: "print('still', x)" }, emit);
            expect(alive.ok).toBe(true);
            expect(outputText(events, 'stdout')).toBe('still 21\n');

            const tooLarge = await service.execute(
                'owner',
                { replId: 'repl-1', source: 'x'.repeat(PYTHON_TOOL_LIMITS.maxSourceBytes + 1) },
                emit
            );
            expect(tooLarge.ok).toBe(false);
            expect(tooLarge.error?.code).toBe('unsupported');

            events.length = 0;
            const stillAlive = await service.execute('owner', { replId: 'repl-1', source: 'print(x)' }, emit);
            expect(stillAlive.ok).toBe(true);
            expect(outputText(events, 'stdout')).toBe('21\n');
        } finally {
            await service.disposeOwner('owner');
        }
    });

    runnableIt('reuses one REPL per target and workspace and supports id aliases', async () => {
        const dir = tempDir();
        const lookup = createLookup(PYTHON as string);
        const children: ChildProcess[] = [];
        const spawnSpy = vi.fn((command: string, args: string[], options: SpawnOptions): ChildProcess => {
            const child = nodeSpawn(command, args, options);
            children.push(child);
            return child;
        });
        const service = new PythonReplService({ lookup, spawn: spawnSpy as never, shutdownGraceMs: 300 });
        const events: (PythonOutputEvent | PythonExitEvent)[] = [];
        const emit = (event: PythonOutputEvent | PythonExitEvent): void => {
            events.push(event);
        };
        try {
            const first = await service.start('owner', startRequest({ replId: 'repl-a', cwd: dir, workspaceRoot: dir }), emit);
            expect(first.ok).toBe(true);
            const second = await service.start('owner', startRequest({ replId: 'repl-b', cwd: dir, workspaceRoot: dir }), emit);
            expect(second.ok).toBe(true);
            expect(second.replId).toBe('repl-b');
            expect(spawnSpy).toHaveBeenCalledTimes(1);
            expect(spawnSpy.mock.calls[0][1]).toEqual([
                '-u',
                '-I',
                path.resolve(__dirname, '../../python/repl_runner.py'),
                '--cwd',
                fs.realpathSync(dir)
            ]);

            expect((await service.execute('owner', { replId: 'repl-a', source: 'shared = 99' }, emit)).ok).toBe(true);
            events.length = 0;
            const viaAlias = await service.execute('owner', { replId: 'repl-b', source: 'print(shared)' }, emit);
            expect(viaAlias.ok).toBe(true);
            expect(outputText(events, 'stdout')).toBe('99\n');
            expect(events.filter((event): event is PythonOutputEvent => 'stream' in event).every((event) => event.id === 'repl-b')).toBe(
                true
            );

            const stopped = await service.stop('owner', 'repl-b');
            expect(stopped).toEqual({ ok: true, stopped: ['repl-b'] });
            const exit = await withTimeout(waitForExitEvent(events));
            expect(exit).toMatchObject({ schema: NUKE_PYTHON_SCHEMA_VERSION, id: 'repl-a', kind: 'repl' });
            const child = children[0];
            const until = Date.now() + 5000;
            while (child.exitCode === null && child.signalCode === null && Date.now() < until) {
                await new Promise((resolve) => setTimeout(resolve, 10));
            }
            expect(child.exitCode !== null || child.signalCode !== null).toBe(true);

            const afterStop = await service.execute('owner', { replId: 'repl-a', source: 'print(1)' }, emit);
            expect(afterStop.ok).toBe(false);
            expect(['notFound', 'transportLost']).toContain(afterStop.error?.code);

            const restarted = await service.start('owner', startRequest({ replId: 'repl-c', cwd: dir, workspaceRoot: dir }), emit);
            expect(restarted.ok).toBe(true);
            expect(spawnSpy).toHaveBeenCalledTimes(2);
            await service.stop('owner', 'repl-c');
        } finally {
            await service.disposeOwner('owner');
        }
    });

    runnableIt('isolates owners and rejects cross-owner operations', async () => {
        const dir = tempDir();
        const lookup = createLookup(PYTHON as string);
        const spawnSpy = vi.fn((command: string, args: string[], options: SpawnOptions): ChildProcess => nodeSpawn(command, args, options));
        const service = new PythonReplService({ lookup, spawn: spawnSpy as never, shutdownGraceMs: 200 });
        const eventsA: (PythonOutputEvent | PythonExitEvent)[] = [];
        const eventsB: (PythonOutputEvent | PythonExitEvent)[] = [];
        try {
            const a = await service.start('owner-a', startRequest({ replId: 'repl-a', cwd: dir, workspaceRoot: dir }), (e) =>
                eventsA.push(e)
            );
            const b = await service.start('owner-b', startRequest({ replId: 'repl-b', cwd: dir, workspaceRoot: dir }), (e) =>
                eventsB.push(e)
            );
            expect(a.ok && b.ok).toBe(true);
            expect(spawnSpy).toHaveBeenCalledTimes(2);

            const denied = await service.execute('owner-b', { replId: 'repl-a', source: 'print(1)' }, (e) => eventsA.push(e));
            expect(denied.ok).toBe(false);
            expect(denied.error?.code).toBe('denied');
            expect(await service.stop('owner-b', 'repl-a')).toEqual({ ok: false, stopped: [] });
            expect(eventsA.some(isExitEvent)).toBe(false);

            expect((await service.execute('owner-a', { replId: 'repl-a', source: 'print("a")' }, (e) => eventsA.push(e))).ok).toBe(true);
            await service.disposeOwner('owner-b');
            const exitB = await withTimeout(waitForExitEvent(eventsB));
            expect(exitB.id).toBe('repl-b');
            expect(eventsA.some(isExitEvent)).toBe(false);
            expect((await service.execute('owner-a', { replId: 'repl-a', source: 'print("still")' }, (e) => eventsA.push(e))).ok).toBe(
                true
            );
        } finally {
            await service.disposeOwner('owner-a');
            await service.disposeOwner('owner-b');
        }
    });

    runnableIt('serializes concurrent execute requests', async () => {
        const dir = tempDir();
        const lookup = createLookup(PYTHON as string);
        const service = new PythonReplService({ lookup, shutdownGraceMs: 300 });
        const events: (PythonOutputEvent | PythonExitEvent)[] = [];
        const emit = (event: PythonOutputEvent | PythonExitEvent): void => {
            events.push(event);
        };
        try {
            await service.start('owner', startRequest({ cwd: dir, workspaceRoot: dir }), emit);
            const order: string[] = [];
            const first = service
                .execute('owner', { replId: 'repl-1', source: "import time\ntime.sleep(0.15)\nprint('one')" }, emit)
                .then((result: PythonReplExecuteResult) => {
                    order.push('one');
                    return result;
                });
            const second = service
                .execute('owner', { replId: 'repl-1', source: "print('two')" }, emit)
                .then((result: PythonReplExecuteResult) => {
                    order.push('two');
                    return result;
                });
            const [r1, r2] = await withTimeout(Promise.all([first, second]));
            expect(r1.ok && r2.ok).toBe(true);
            expect(order).toEqual(['one', 'two']);
            const stdout = outputText(events, 'stdout');
            expect(stdout.indexOf('one')).toBeGreaterThanOrEqual(0);
            expect(stdout.indexOf('one')).toBeLessThan(stdout.indexOf('two'));
        } finally {
            await service.disposeOwner('owner');
        }
    });

    runnableIt('marks a crashed REPL dead and emits an exit event', async () => {
        const dir = tempDir();
        const lookup = createLookup(PYTHON as string);
        const service = new PythonReplService({ lookup, shutdownGraceMs: 300 });
        const events: (PythonOutputEvent | PythonExitEvent)[] = [];
        const emit = (event: PythonOutputEvent | PythonExitEvent): void => {
            events.push(event);
        };
        try {
            await service.start('owner', startRequest({ cwd: dir, workspaceRoot: dir }), emit);
            const result = await withTimeout(
                service.execute('owner', { replId: 'repl-1', source: 'import os, signal\nos.kill(os.getpid(), signal.SIGKILL)' }, emit)
            );
            expect(result.ok).toBe(false);
            expect(result.error?.code).toBe('transportLost');
            const exit = await withTimeout(waitForExitEvent(events));
            expect(exit.kind).toBe('repl');
            expect(exit.id).toBe('repl-1');
            expect(exit.error?.code).toBe('transportLost');
            const afterCrash = await service.execute('owner', { replId: 'repl-1', source: 'print(1)' }, emit);
            expect(afterCrash.ok).toBe(false);
            expect(['notFound', 'transportLost']).toContain(afterCrash.error?.code);
        } finally {
            await service.disposeOwner('owner');
        }
    });

    it('rejects stale targets, invalid workspaces, and invalid starts before spawning', async () => {
        const dir = tempDir();
        const outside = tempDir();
        const spawnSpy = vi.fn();
        const staleService = new PythonReplService({
            lookup: createLookup('/nonexistent/python', { error: 'staleTarget' }),
            spawn: spawnSpy as never
        });
        const stale = await staleService.start('owner', startRequest({ cwd: dir, workspaceRoot: dir }), () => undefined);
        expect(stale.ok).toBe(false);
        expect(stale.error?.code).toBe('staleTarget');

        const service = new PythonReplService({ lookup: createLookup('/nonexistent/python'), spawn: spawnSpy as never });
        const missingCwd = await service.start(
            'owner',
            startRequest({ cwd: path.join(dir, 'missing'), workspaceRoot: dir }),
            () => undefined
        );
        expect(missingCwd.ok).toBe(false);
        expect(missingCwd.error?.code).toBe('notFound');

        const outsideCwd = await service.start('owner', startRequest({ cwd: outside, workspaceRoot: dir }), () => undefined);
        expect(outsideCwd.ok).toBe(false);
        expect(outsideCwd.error?.code).toBe('denied');

        const badReplId = await service.start('owner', startRequest({ replId: '', cwd: dir, workspaceRoot: dir }), () => undefined);
        expect(badReplId.ok).toBe(false);
        expect(badReplId.error?.code).toBe('denied');

        expect(spawnSpy).not.toHaveBeenCalled();
    });

    it('returns a bounded error when spawn throws', async () => {
        const dir = tempDir();
        const spawnSpy = vi.fn(() => {
            throw new Error('executable /secret/path');
        });
        const service = new PythonReplService({ lookup: createLookup('/secret/path'), spawn: spawnSpy as never });
        const result = await service.start('owner', startRequest({ cwd: dir, workspaceRoot: dir }), () => undefined);
        expect(result.ok).toBe(false);
        expect(result.error?.code).toBe('unavailableTarget');
        expect(result.error?.message).not.toContain('/secret');
    });

    it('aborts on an unknown protocol version with a structured exit event', async () => {
        const dir = tempDir();
        const fakeChild = new (class extends EventEmitter {
            stdin = new PassThrough();
            stdout = new PassThrough();
            stderr = new PassThrough();
            pid = 424242;
            exitCode = null;
            signalCode = null;
            kill = vi.fn(() => true);
        })();
        const spawnSpy = vi.fn(() => fakeChild as unknown as ChildProcess);
        const service = new PythonReplService({
            lookup: createLookup('/fake/python'),
            spawn: spawnSpy as never,
            platform: 'win32',
            shutdownGraceMs: 100
        });
        const events: (PythonOutputEvent | PythonExitEvent)[] = [];
        const emit = (event: PythonOutputEvent | PythonExitEvent): void => {
            events.push(event);
        };
        const started = await service.start('owner', startRequest({ cwd: dir, workspaceRoot: dir }), emit);
        expect(started.ok).toBe(true);
        fakeChild.stdout.write(encodeFrame({ v: 2, kind: 'output', id: 'r1', stream: 'stdout', text: 'bad' }));
        const exit = await withTimeout(waitForExitEvent(events));
        expect(exit.kind).toBe('repl');
        expect(exit.error?.code).toBe('unsupported');
        expect(fakeChild.kill).toHaveBeenCalledWith('SIGKILL');
        const executed = await service.execute('owner', { replId: 'repl-1', source: 'print(1)' }, emit);
        expect(executed.ok).toBe(false);
    });

    runnableIt('streams child stderr diagnostics as bounded output events', async () => {
        const dir = tempDir();
        const fakeChild = new (class extends EventEmitter {
            stdin = new PassThrough();
            stdout = new PassThrough();
            stderr = new PassThrough();
            pid = 424243;
            exitCode = null;
            signalCode = null;
            kill = vi.fn(() => true);
        })();
        const service = new PythonReplService({
            lookup: createLookup('/fake/python'),
            spawn: vi.fn(() => fakeChild as unknown as ChildProcess) as never,
            platform: 'win32',
            shutdownGraceMs: 100
        });
        const events: (PythonOutputEvent | PythonExitEvent)[] = [];
        const emit = (event: PythonOutputEvent | PythonExitEvent): void => {
            events.push(event);
        };
        try {
            await service.start('owner', startRequest({ cwd: dir, workspaceRoot: dir }), emit);
            fakeChild.stderr.write('diagnostic line\n');
            await new Promise((resolve) => setImmediate(resolve));
            expect(outputText(events, 'stderr')).toContain('diagnostic line');
        } finally {
            await service.disposeOwner('owner');
            fakeChild.emit('close', 0, null);
        }
    });
});
