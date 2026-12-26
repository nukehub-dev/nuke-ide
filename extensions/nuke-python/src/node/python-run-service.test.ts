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
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PythonTargetResolution } from 'nuke-core/lib/common/python-target-protocol';
import {
    NUKE_PYTHON_SCHEMA_VERSION,
    PYTHON_TOOL_LIMITS,
    PythonExitEvent,
    PythonOutputEvent,
    PythonRunRequest
} from '../common/nuke-python-protocol';
import { PythonTargetLookup } from './python-target-lookup';
import { PythonRunService } from './python-run-service';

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
    const target = {
        id: targetId,
        kind: 'venv' as const,
        displayName: 'Test Python',
        revision
    };
    const resolution: PythonTargetResolution = overrides?.error
        ? {
              error: overrides.error,
              message:
                  overrides.error === 'staleTarget' ? 'Python target changed since it was selected.' : 'Python target is not available.'
          }
        : {
              target,
              launch: {
                  targetId,
                  revision,
                  executable,
                  kind: 'venv',
                  cwdPolicy: 'document',
                  environment: overrides?.environment ?? { PATH: process.env.PATH ?? '' }
              }
          };
    return {
        resolveExactTarget: vi.fn(async () => resolution)
    };
}

function request(overrides: Partial<PythonRunRequest> = {}): PythonRunRequest {
    return {
        targetId: 'py-target',
        targetRevision: 'rev-1',
        scriptPath: '',
        args: [],
        cwd: '',
        ...overrides
    };
}

function isExitEvent(event: PythonOutputEvent | PythonExitEvent): event is PythonExitEvent {
    return !('stream' in event);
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

async function waitForExit(events: (PythonOutputEvent | PythonExitEvent)[]): Promise<PythonExitEvent> {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
        const exit = events.find(isExitEvent);
        if (exit) {
            return exit;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('timed out waiting for exit event');
}

const tempDirs: string[] = [];

function tempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-python-run-test-'));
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

describe('PythonRunService', () => {
    runnableIt('runs a script with structured arguments and exact spawn options', async () => {
        const dir = tempDir();
        const script = path.join(dir, 'args.py');
        fs.writeFileSync(
            script,
            'import json, os, sys\nprint(json.dumps({"args": sys.argv[1:], "cwd": os.path.realpath(os.getcwd())}), flush=True)\n',
            'utf8'
        );
        const spawnCalls: { command: string; args: string[]; options: SpawnOptions }[] = [];
        const spawnSpy = vi.fn((command: string, args: string[], options: SpawnOptions): ChildProcess => {
            spawnCalls.push({ command, args, options });
            return nodeSpawn(command, args, options);
        });
        const lookup = createLookup(PYTHON as string);
        const service = new PythonRunService({ lookup, spawn: spawnSpy as never });
        const events: (PythonOutputEvent | PythonExitEvent)[] = [];
        const emit = (event: PythonOutputEvent | PythonExitEvent): void => {
            events.push(event);
        };
        const args = ['two words', 'héllo 🚀', '; touch /tmp/nope', '$(echo nope)', '`uname`', '--flag'];
        const result = await service.run('owner', request({ scriptPath: script, args }), emit);
        expect(result.ok).toBe(true);
        expect(result.runId).toBeTruthy();
        const exit = await withTimeout(waitForExit(events));
        expect(exit).toMatchObject({ schema: NUKE_PYTHON_SCHEMA_VERSION, id: result.runId, kind: 'file', exitCode: 0 });
        expect(exit.error).toBeUndefined();
        const output = events
            .filter((event): event is PythonOutputEvent => 'stream' in event)
            .filter((event) => event.stream === 'stdout')
            .map((event) => event.text)
            .join('');
        const parsed = JSON.parse(output.trim()) as { args: string[]; cwd: string };
        expect(parsed.args).toEqual(args);
        expect(parsed.cwd).toBe(fs.realpathSync(dir));
        expect(spawnCalls).toHaveLength(1);
        expect(spawnCalls[0].command).toBe(PYTHON);
        expect(spawnCalls[0].args).toEqual(['-u', fs.realpathSync(script), ...args]);
        expect(spawnCalls[0].options.shell).toBe(false);
        expect(spawnCalls[0].options.cwd).toBe(fs.realpathSync(dir));
        expect(spawnCalls[0].options.detached).toBe(process.platform !== 'win32');
        expect(spawnCalls[0].options.env).toEqual({ PATH: process.env.PATH ?? '' });
    });

    runnableIt('streams stdout and stderr and reports nonzero exit codes', async () => {
        const dir = tempDir();
        const script = path.join(dir, 'streams.py');
        fs.writeFileSync(script, 'import sys\nprint("out line")\nprint("err line", file=sys.stderr)\nsys.exit(7)\n', 'utf8');
        const service = new PythonRunService({ lookup: createLookup(PYTHON as string) });
        const events: (PythonOutputEvent | PythonExitEvent)[] = [];
        const result = await service.run('owner', request({ scriptPath: script, cwd: dir }), (event) => events.push(event));
        expect(result.ok).toBe(true);
        const exit = await withTimeout(waitForExit(events));
        expect(exit.exitCode).toBe(7);
        expect(exit.error).toBeUndefined();
        const stdout = events
            .filter((event): event is PythonOutputEvent => 'stream' in event && event.stream === 'stdout')
            .map((event) => event.text)
            .join('');
        const stderr = events
            .filter((event): event is PythonOutputEvent => 'stream' in event && event.stream === 'stderr')
            .map((event) => event.text)
            .join('');
        expect(stdout).toContain('out line');
        expect(stderr).toContain('err line');
    });

    runnableIt('defaults cwd to the script directory and rejects scripts/cwd outside the workspace', async () => {
        const workspace = tempDir();
        const outside = tempDir();
        const script = path.join(workspace, 'hello.py');
        fs.writeFileSync(script, 'print("ok")\n', 'utf8');
        const outsideScript = path.join(outside, 'bad.py');
        fs.writeFileSync(outsideScript, 'print("bad")\n', 'utf8');
        const spawnSpy = vi.fn(nodeSpawn);
        const service = new PythonRunService({ lookup: createLookup(PYTHON as string), spawn: spawnSpy as never });

        const okEvents: (PythonOutputEvent | PythonExitEvent)[] = [];
        const ok = await service.run('owner', request({ scriptPath: script, workspaceRoot: workspace, cwd: '' }), (event) =>
            okEvents.push(event)
        );
        expect(ok.ok).toBe(true);
        await withTimeout(waitForExit(okEvents));

        const outsideResult = await service.run(
            'owner',
            request({ scriptPath: outsideScript, workspaceRoot: workspace, cwd: workspace }),
            () => undefined
        );
        expect(outsideResult.ok).toBe(false);
        expect(outsideResult.error?.code).toBe('denied');

        const cwdResult = await service.run(
            'owner',
            request({ scriptPath: script, workspaceRoot: workspace, cwd: outside }),
            () => undefined
        );
        expect(cwdResult.ok).toBe(false);
        expect(cwdResult.error?.code).toBe('denied');

        const missingResult = await service.run(
            'owner',
            request({ scriptPath: path.join(workspace, 'missing.py'), workspaceRoot: workspace, cwd: workspace }),
            () => undefined
        );
        expect(missingResult.ok).toBe(false);
        expect(missingResult.error?.code).toBe('notFound');

        const relativeResult = await service.run('owner', request({ scriptPath: 'hello.py', cwd: workspace }), () => undefined);
        expect(relativeResult.ok).toBe(false);
        expect(relativeResult.error?.code).toBe('denied');

        expect(spawnSpy).toHaveBeenCalledTimes(1);
    });

    runnableIt('reports SIGKILL as a possible out-of-memory kill', async () => {
        const dir = tempDir();
        const script = path.join(dir, 'sleep.py');
        fs.writeFileSync(script, 'import time\ntime.sleep(30)\n', 'utf8');
        let child: ChildProcess | undefined;
        const spawnSpy = vi.fn((command: string, args: string[], options: SpawnOptions): ChildProcess => {
            child = nodeSpawn(command, args, options);
            return child;
        });
        const service = new PythonRunService({ lookup: createLookup(PYTHON as string), spawn: spawnSpy as never });
        const events: (PythonOutputEvent | PythonExitEvent)[] = [];
        const result = await service.run('owner', request({ scriptPath: script, cwd: dir }), (event) => events.push(event));
        expect(result.ok).toBe(true);
        expect(child?.pid).toBeGreaterThan(0);
        process.kill(child!.pid!, 'SIGKILL');
        const exit = await withTimeout(waitForExit(events));
        expect(exit.signal).toBe('SIGKILL');
        expect(exit.exitCode).toBeUndefined();
        expect(exit.error?.message).toMatch(/SIGKILL/i);
        expect(exit.error?.message).toMatch(/out-of-memory/i);
    });

    runnableIt('stop kills the owned process group, ignores SIGTERM, and isolates owners', async () => {
        const dir = tempDir();
        const script = path.join(dir, 'tree.py');
        fs.writeFileSync(
            script,
            [
                'import subprocess, sys, time',
                "p = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)'])",
                'print(p.pid, flush=True)',
                'time.sleep(30)'
            ].join('\n') + '\n',
            'utf8'
        );
        let child: ChildProcess | undefined;
        const spawnSpy = vi.fn((command: string, args: string[], options: SpawnOptions): ChildProcess => {
            child = nodeSpawn(command, args, options);
            return child;
        });
        const lookup = createLookup(PYTHON as string);
        const service = new PythonRunService({ lookup, spawn: spawnSpy as never, shutdownGraceMs: 150 });
        const events: (PythonOutputEvent | PythonExitEvent)[] = [];
        const emit = (event: PythonOutputEvent | PythonExitEvent): void => {
            events.push(event);
        };
        const result = await service.run('owner-a', request({ scriptPath: script, cwd: dir }), emit);
        expect(result.ok).toBe(true);
        expect(child?.pid).toBeGreaterThan(0);
        const deadline = Date.now() + 10_000;
        let grandchildPid: number | undefined;
        while (Date.now() < deadline && grandchildPid === undefined) {
            const stdout = events
                .filter((event): event is PythonOutputEvent => 'stream' in event && event.stream === 'stdout')
                .map((event) => event.text)
                .join('');
            const match = /\b(\d+)\b/.exec(stdout);
            if (match) {
                grandchildPid = Number(match[1]);
                break;
            }
            await new Promise((resolve) => setTimeout(resolve, 25));
        }
        expect(grandchildPid).toBeGreaterThan(0);

        const wrongOwner = await service.stop('owner-b', result.runId);
        expect(wrongOwner).toEqual({ ok: false, stopped: [] });
        expect((await service.stop('owner-b')).stopped).toEqual([]);
        expect(events.some(isExitEvent)).toBe(false);

        const stopped = await service.stop('owner-a', result.runId);
        expect(stopped).toEqual({ ok: true, stopped: [result.runId] });
        const exit = await withTimeout(waitForExit(events));
        expect(exit.signal === 'SIGTERM' || exit.signal === 'SIGKILL').toBe(true);
        if (process.platform !== 'win32' && grandchildPid) {
            const checkDead = (): boolean => {
                try {
                    process.kill(grandchildPid as number, 0);
                    return false;
                } catch {
                    return true;
                }
            };
            const until = Date.now() + 5000;
            while (!checkDead() && Date.now() < until) {
                await new Promise((resolve) => setTimeout(resolve, 25));
            }
            expect(checkDead()).toBe(true);
        }
        // No owned work remains after exit.
        expect(await service.stop('owner-a')).toEqual({ ok: true, stopped: [] });
    });

    runnableIt('truncates output beyond 8 MiB, emits one system notice, and keeps draining', async () => {
        const dir = tempDir();
        const script = path.join(dir, 'huge.py');
        const total = PYTHON_TOOL_LIMITS.maxOutputBytes + 2048;
        fs.writeFileSync(script, `import sys\nsys.stdout.write("x" * ${total})\n`, 'utf8');
        const service = new PythonRunService({ lookup: createLookup(PYTHON as string) });
        const events: (PythonOutputEvent | PythonExitEvent)[] = [];
        const result = await service.run('owner', request({ scriptPath: script, cwd: dir }), (event) => events.push(event));
        expect(result.ok).toBe(true);
        const exit = await withTimeout(waitForExit(events), 30_000);
        expect(exit.exitCode).toBe(0);
        const outputs = events.filter((event): event is PythonOutputEvent => 'stream' in event && event.stream === 'stdout');
        const totalBytes = outputs.reduce((sum, event) => sum + Buffer.byteLength(event.text, 'utf8'), 0);
        expect(totalBytes).toBe(PYTHON_TOOL_LIMITS.maxOutputBytes);
        const system = events.filter((event): event is PythonOutputEvent => 'stream' in event && event.stream === 'system');
        expect(system).toHaveLength(1);
        expect(system[0].text).toMatch(/truncated/i);
    });

    it('rejects stale/unavailable targets before spawning', async () => {
        const spawnSpy = vi.fn();
        const dir = tempDir();
        const script = path.join(dir, 'x.py');
        fs.writeFileSync(script, 'print(1)\n', 'utf8');
        for (const error of ['staleTarget', 'unavailableTarget'] as const) {
            const service = new PythonRunService({ lookup: createLookup('/nonexistent/python', { error }), spawn: spawnSpy as never });
            const result = await service.run('owner', request({ scriptPath: script, cwd: dir }), () => undefined);
            expect(result.ok).toBe(false);
            expect(result.error?.code).toBe(error);
        }
        expect(spawnSpy).not.toHaveBeenCalled();
    });

    it('returns a structured error when spawn fails', async () => {
        const dir = tempDir();
        const script = path.join(dir, 'x.py');
        fs.writeFileSync(script, 'print(1)\n', 'utf8');
        const spawnSpy = vi.fn(() => {
            throw new Error('secret command line /secret/python');
        });
        const service = new PythonRunService({ lookup: createLookup('/nonexistent/python'), spawn: spawnSpy as never });
        const result = await service.run('owner', request({ scriptPath: script, cwd: dir }), () => undefined);
        expect(result.ok).toBe(false);
        expect(result.error?.code).toBe('unavailableTarget');
        expect(result.error?.message).not.toContain('/secret');
    });

    it('rejects an empty owner and invalid arguments', async () => {
        const dir = tempDir();
        const script = path.join(dir, 'x.py');
        fs.writeFileSync(script, 'print(1)\n', 'utf8');
        const service = new PythonRunService({ lookup: createLookup('/nonexistent/python') });
        expect((await service.run('', request({ scriptPath: script, cwd: dir }), () => undefined)).error?.code).toBe('denied');
        const invalid = await service.run(
            'owner',
            request({ scriptPath: script, cwd: dir, args: ['ok', 4 as unknown as string] }),
            () => undefined
        );
        expect(invalid.ok).toBe(false);
        expect(invalid.error?.code).toBe('failed');
    });

    runnableIt('disposeOwner stops owned work and leaves other owners running', async () => {
        const dir = tempDir();
        const script = path.join(dir, 'sleep.py');
        fs.writeFileSync(script, 'import time\ntime.sleep(30)\n', 'utf8');
        const lookup = createLookup(PYTHON as string);
        const service = new PythonRunService({ lookup, shutdownGraceMs: 150 });
        const eventsA: (PythonOutputEvent | PythonExitEvent)[] = [];
        const eventsB: (PythonOutputEvent | PythonExitEvent)[] = [];
        const a = await service.run('owner-a', request({ scriptPath: script, cwd: dir }), (event) => eventsA.push(event));
        const b = await service.run('owner-b', request({ scriptPath: script, cwd: dir }), (event) => eventsB.push(event));
        expect(a.ok && b.ok).toBe(true);
        await service.disposeOwner('owner-a');
        const exitA = await withTimeout(waitForExit(eventsA));
        expect(exitA.kind).toBe('file');
        expect(eventsB.some(isExitEvent)).toBe(false);
        expect((await service.stop('owner-b', b.runId)).ok).toBe(true);
        await withTimeout(waitForExit(eventsB));
    });
});
