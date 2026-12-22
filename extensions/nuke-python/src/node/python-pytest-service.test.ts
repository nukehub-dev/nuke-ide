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
import { NUKE_PYTHON_SCHEMA_VERSION, PytestEvent, PytestRequest, PythonExitEvent, PythonOutputEvent } from '../common/nuke-python-protocol';
import { PythonPytestService } from './python-pytest-service';
import { PythonTargetLookup } from './python-target-lookup';

function findPythonWithPytest(): string | undefined {
    const candidates = [process.env.NUKE_TEST_PYTHON, 'python3', 'python'].filter((candidate): candidate is string => Boolean(candidate));
    for (const candidate of candidates) {
        const probe = spawnSync(candidate, ['-c', 'import pytest, sys; print(sys.executable)'], { encoding: 'utf8' });
        if (probe.status === 0) {
            const resolved = probe.stdout.trim();
            return resolved.length > 0 ? resolved : candidate;
        }
    }
    return undefined;
}

const PYTHON = findPythonWithPytest();
const runnableIt = PYTHON ? it : it.skip;

function createLookup(
    executable: string,
    overrides?: { error?: 'staleTarget' | 'unavailableTarget'; environment?: Record<string, string> }
): PythonTargetLookup {
    const resolution: PythonTargetResolution = overrides?.error
        ? {
              error: overrides.error,
              message:
                  overrides.error === 'staleTarget' ? 'Python target changed since it was selected.' : 'Python target is not available.'
          }
        : {
              target: { id: 'py-target', kind: 'venv', displayName: 'Test Python', revision: 'rev-1' },
              launch: {
                  targetId: 'py-target',
                  revision: 'rev-1',
                  executable,
                  kind: 'venv',
                  cwdPolicy: 'document',
                  environment: overrides?.environment ?? { PATH: process.env.PATH ?? '' }
              }
          };
    return { resolveExactTarget: vi.fn(async () => resolution) };
}

function request(workspaceRoot: string, overrides: Partial<PytestRequest> = {}): PytestRequest {
    return {
        targetId: 'py-target',
        targetRevision: 'rev-1',
        workspaceRoot,
        cwd: workspaceRoot,
        targets: [],
        ...overrides
    };
}

function outputText(events: (PythonOutputEvent | PythonExitEvent)[]): string {
    return events
        .filter((event): event is PythonOutputEvent => 'stream' in event)
        .map((event) => event.text)
        .join('');
}

const tempDirs: string[] = [];
function tempDir(prefix = 'nuke-python-pytest-test-'): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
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

function writeFile(root: string, relative: string, content: string): string {
    const filePath = path.join(root, relative);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content, 'utf8');
    return filePath;
}

describe('PythonPytestService', () => {
    runnableIt('discovers parameterized tests, streams output, and sets private event env', async () => {
        const workspace = tempDir();
        writeFile(
            workspace,
            'tests/test_math.py',
            [
                'import pytest',
                '',
                '@pytest.mark.parametrize("x", [1, 2])',
                'def test_square(x):',
                '    assert x * x > 0',
                '',
                'def test_add():',
                '    assert 1 + 1 == 2',
                ''
            ].join('\n')
        );
        const tempRoot = tempDir('nuke-pytest-temp-');
        const pythonDir = path.resolve(__dirname, '../../python');
        const spawnCalls: { args: string[]; options: SpawnOptions }[] = [];
        let privateEnvObserved = false;
        const spawnSpy = vi.fn((command: string, args: string[], options: SpawnOptions): ChildProcess => {
            spawnCalls.push({ args, options });
            const envFile = options.env?.NUKE_PYTEST_EVENT_FILE;
            if (envFile && fs.existsSync(envFile)) {
                privateEnvObserved = true;
                if (process.platform !== 'win32') {
                    const dirMode = fs.statSync(path.dirname(envFile)).mode & 0o077;
                    const fileMode = fs.statSync(envFile).mode & 0o077;
                    expect(dirMode).toBe(0);
                    expect(fileMode).toBe(0);
                }
            }
            return nodeSpawn(command, args, options);
        });
        const lookup = createLookup(PYTHON as string, {
            environment: { PATH: process.env.PATH ?? '', PYTHONPATH: '/existing/pythonpath' }
        });
        const service = new PythonPytestService({
            lookup,
            spawn: spawnSpy as never,
            tempRoot,
            shutdownGraceMs: 300
        });
        const events: (PythonOutputEvent | PythonExitEvent)[] = [];
        const result = await service.discover('owner', request(workspace, { targets: ['tests/test_math.py'] }), (event) =>
            events.push(event)
        );
        expect(result.ok).toBe(true);
        expect(result.error).toBeUndefined();
        const nodeIds = result.tests.map((test) => test.nodeId);
        expect(nodeIds).toEqual(
            expect.arrayContaining([
                'tests/test_math.py::test_square[1]',
                'tests/test_math.py::test_square[2]',
                'tests/test_math.py::test_add'
            ])
        );
        const add = result.tests.find((test) => test.nodeId === 'tests/test_math.py::test_add');
        expect(add).toMatchObject({ name: 'test_add', file: path.join(workspace, 'tests/test_math.py') });
        expect(add?.line).toBeGreaterThanOrEqual(1);

        expect(privateEnvObserved).toBe(true);
        expect(spawnCalls).toHaveLength(1);
        const call = spawnCalls[0];
        expect(call.options.shell).toBe(false);
        expect(call.options.cwd).toBe(fs.realpathSync(workspace));
        expect(call.options.detached).toBe(process.platform !== 'win32');
        expect(call.args).toEqual([
            '-m',
            'pytest',
            '-p',
            'nuke_pytest_events',
            '--collect-only',
            fs.realpathSync(path.join(workspace, 'tests/test_math.py'))
        ]);
        expect(call.options.env?.PYTHONPATH).toBe(`${pythonDir}${path.delimiter}/existing/pythonpath`);
        expect(call.options.env?.PATH).toBe(process.env.PATH ?? '');

        const outputEvents = events.filter((event): event is PythonOutputEvent => 'stream' in event);
        expect(outputEvents.length).toBeGreaterThan(0);
        expect(outputEvents.every((event) => event.schema === NUKE_PYTHON_SCHEMA_VERSION && event.kind === 'pytest')).toBe(true);
        const exit = events.find((event): event is PythonExitEvent => !('stream' in event));
        expect(exit).toMatchObject({ schema: NUKE_PYTHON_SCHEMA_VERSION, kind: 'pytest', exitCode: 0 });
        expect(fs.readdirSync(tempRoot)).toEqual([]);
    });

    runnableIt('reports pass/fail/skip/xfail/xpass/setup-error outcomes and bounded failures', async () => {
        const workspace = tempDir();
        writeFile(
            workspace,
            'test_outcomes.py',
            [
                'import pytest',
                '',
                'def test_pass():',
                '    assert True',
                '',
                'def test_fail():',
                '    assert False, "expected failure detail"',
                '',
                '@pytest.mark.skip(reason="skip reason")',
                'def test_skip():',
                '    pass',
                '',
                '@pytest.mark.xfail(reason="xfail reason")',
                'def test_xfail():',
                '    assert False',
                '',
                '@pytest.mark.xfail(reason="xpass reason")',
                'def test_xpass():',
                '    assert True',
                '',
                '@pytest.fixture',
                'def broken_fixture():',
                '    raise RuntimeError("fixture boom")',
                '',
                'def test_setup_error(broken_fixture):',
                '    pass',
                ''
            ].join('\n')
        );
        const tempRoot = tempDir('nuke-pytest-temp-');
        const service = new PythonPytestService({
            lookup: createLookup(PYTHON as string),
            tempRoot,
            shutdownGraceMs: 300
        });
        const events: (PythonOutputEvent | PythonExitEvent)[] = [];
        const result = await service.run('owner', request(workspace, { targets: ['test_outcomes.py'] }), (event) => events.push(event));
        expect(result.ok).toBe(true);
        expect(result.exitCode).toBe(1);
        expect(result.error).toBeUndefined();
        const byType = new Map<string, PytestEvent[]>();
        for (const event of result.events) {
            const list = byType.get(event.type) ?? [];
            list.push(event);
            byType.set(event.type, list);
        }
        expect(byType.get('passed')?.some((event) => event.nodeId === 'test_outcomes.py::test_pass')).toBe(true);
        const failed = byType.get('failed')?.find((event) => event.nodeId === 'test_outcomes.py::test_fail');
        expect(failed?.outcome).toBe('failed');
        expect(failed?.message).toContain('expected failure detail');
        expect(typeof failed?.duration).toBe('number');
        expect(typeof failed?.line).toBe('number');
        expect(byType.get('skipped')?.some((event) => event.nodeId === 'test_outcomes.py::test_skip')).toBe(true);
        expect(byType.get('xfailed')?.some((event) => event.nodeId === 'test_outcomes.py::test_xfail')).toBe(true);
        expect(byType.get('xpassed')?.some((event) => event.nodeId === 'test_outcomes.py::test_xpass')).toBe(true);
        const setupError = byType.get('error')?.find((event) => event.nodeId === 'test_outcomes.py::test_setup_error');
        expect(setupError?.message).toContain('fixture boom');
        expect(byType.get('started')?.some((event) => event.nodeId === 'test_outcomes.py::test_pass')).toBe(true);

        const output = outputText(events);
        expect(output.length).toBeGreaterThan(0);
        const exit = events.find((event): event is PythonExitEvent => !('stream' in event));
        expect(exit).toMatchObject({ kind: 'pytest', exitCode: 1 });
        expect(fs.readdirSync(tempRoot)).toEqual([]);
    });

    runnableIt('reports collection/import errors and empty collection without faking pass', async () => {
        const workspace = tempDir();
        writeFile(workspace, 'test_bad_import.py', 'import definitely_missing_module_xyz_abc\n');
        fs.mkdirSync(path.join(workspace, 'empty'));
        const tempRoot = tempDir('nuke-pytest-temp-');
        const service = new PythonPytestService({
            lookup: createLookup(PYTHON as string),
            tempRoot,
            shutdownGraceMs: 300
        });

        const discovery = await service.discover('owner', request(workspace, { targets: ['test_bad_import.py'] }), () => undefined);
        expect(discovery.ok).toBe(false);
        expect(discovery.tests).toEqual([]);
        expect(discovery.error).toMatch(/definitely_missing_module_xyz_abc|ModuleNotFoundError/);

        const runEvents: (PythonOutputEvent | PythonExitEvent)[] = [];
        const failedRun = await service.run('owner', request(workspace, { targets: ['test_bad_import.py'] }), (event) =>
            runEvents.push(event)
        );
        expect(failedRun.exitCode).toBe(2);
        expect(failedRun.events.some((event) => event.type === 'error' && /definitely_missing/.test(event.message ?? ''))).toBe(true);
        expect(failedRun.events.some((event) => event.type === 'passed')).toBe(false);

        const emptyDiscovery = await service.discover('owner', request(workspace, { targets: ['empty'] }), () => undefined);
        expect(emptyDiscovery).toEqual({ ok: true, tests: [] });
        const emptyRun = await service.run('owner', request(workspace, { targets: ['empty'] }), () => undefined);
        expect(emptyRun.ok).toBe(true);
        expect(emptyRun.exitCode).toBe(5);
        expect(emptyRun.events.some((event) => event.type === 'passed' || event.type === 'failed')).toBe(false);
        expect(fs.readdirSync(tempRoot)).toEqual([]);
    });

    runnableIt('stop kills a running pytest process group, cancels the result, and cleans temp files', async () => {
        const workspace = tempDir();
        writeFile(workspace, 'test_slow.py', ['import time', '', 'def test_slow():', '    time.sleep(30)', ''].join('\n'));
        const tempRoot = tempDir('nuke-pytest-temp-');
        let child: ChildProcess | undefined;
        const spawnSpy = vi.fn((command: string, args: string[], options: SpawnOptions): ChildProcess => {
            child = nodeSpawn(command, args, options);
            return child;
        });
        const service = new PythonPytestService({
            lookup: createLookup(PYTHON as string),
            spawn: spawnSpy as never,
            tempRoot,
            shutdownGraceMs: 300
        });
        let resolveRunId!: (id: string) => void;
        const runIdPromise = new Promise<string>((resolve) => {
            resolveRunId = resolve;
        });
        const emit = (event: PythonOutputEvent | PythonExitEvent): void => {
            if ('stream' in event) {
                resolveRunId(event.id);
            }
        };
        const runPromise = service.run('owner', request(workspace, { targets: ['test_slow.py'] }), emit);
        const runId = await Promise.race([
            runIdPromise,
            new Promise<string>((_, reject) => setTimeout(() => reject(new Error('no run id')), 5000))
        ]);
        expect(fs.readdirSync(tempRoot).length).toBe(1);

        const wrongOwner = await service.stop('other-owner', runId);
        expect(wrongOwner).toEqual({ ok: false, stopped: [] });
        expect(fs.readdirSync(tempRoot).length).toBe(1);

        const stopped = await service.stop('owner', runId);
        expect(stopped).toEqual({ ok: true, stopped: [runId] });
        const result = await runPromise;
        expect(result.ok).toBe(false);
        expect(result.error).toMatch(/stopped/i);
        expect(fs.readdirSync(tempRoot)).toEqual([]);
        const targetChild = child;
        expect(targetChild).toBeDefined();
        const deadline = Date.now() + 5000;
        while (targetChild!.exitCode === null && targetChild!.signalCode === null && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(targetChild!.exitCode !== null || targetChild!.signalCode !== null).toBe(true);
    });

    runnableIt('stop without an id stops all owned jobs only', async () => {
        const workspace = tempDir();
        writeFile(workspace, 'test_slow.py', ['import time', 'def test_slow():', '    time.sleep(30)', ''].join('\n'));
        const tempRoot = tempDir('nuke-pytest-temp-');
        const service = new PythonPytestService({
            lookup: createLookup(PYTHON as string),
            tempRoot,
            shutdownGraceMs: 200
        });
        const runIds: string[] = [];
        const emit = (event: PythonOutputEvent | PythonExitEvent): void => {
            if ('stream' in event && event.kind === 'pytest') {
                runIds.push(event.id);
            }
        };
        const first = service.run('owner-a', request(workspace, { targets: ['test_slow.py'] }), emit);
        const second = service.run('owner-b', request(workspace, { targets: ['test_slow.py'] }), emit);
        const deadline = Date.now() + 5000;
        while ((runIds.length < 2 || new Set(runIds).size < 2) && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(new Set(runIds).size).toBe(2);
        const stopped = await service.stop('owner-a');
        expect(stopped.ok).toBe(true);
        expect(stopped.stopped).toHaveLength(1);
        const firstResult = await first;
        expect(firstResult.ok).toBe(false);
        expect(secondResultStillRunning(second)).toBe(true);
        await service.disposeOwner('owner-b');
        const secondResult = await second;
        expect(secondResult.ok).toBe(false);
        expect(fs.readdirSync(tempRoot)).toEqual([]);
    });

    runnableIt('rejects targets/cwd outside the workspace, option-like targets, and empty targets', async () => {
        const workspace = tempDir();
        const outside = tempDir();
        const outsideFile = writeFile(outside, 'test_outside.py', 'def test_x():\n    assert True\n');
        const insideFile = path.join(workspace, 'test_inside.py');
        writeFile(workspace, 'test_inside.py', 'def test_x():\n    assert True\n');
        const tempRoot = tempDir('nuke-pytest-temp-');
        const spawnSpy = vi.fn();
        const service = new PythonPytestService({
            lookup: createLookup(PYTHON as string),
            spawn: spawnSpy as never,
            tempRoot
        });
        const outsideTarget = await service.discover('owner', request(workspace, { targets: [outsideFile] }), () => undefined);
        expect(outsideTarget.ok).toBe(false);
        expect(outsideTarget.error).toMatch(/inside the workspace/i);

        const outsideCwd = await service.discover('owner', request(workspace, { cwd: outside, targets: [insideFile] }), () => undefined);
        expect(outsideCwd.ok).toBe(false);
        expect(outsideCwd.error).toMatch(/inside the workspace/i);

        const optionTarget = await service.run('owner', request(workspace, { targets: ['-k'] }), () => undefined);
        expect(optionTarget.ok).toBe(false);
        expect(optionTarget.error).toMatch(/option/i);

        const emptyTargets = await service.run('owner', request(workspace, { targets: [] }), () => undefined);
        expect(emptyTargets.ok).toBe(false);
        expect(emptyTargets.error).toBeTruthy();

        const missingTarget = await service.discover('owner', request(workspace, { targets: ['missing.py'] }), () => undefined);
        expect(missingTarget.ok).toBe(false);

        const missingWorkspace = await service.discover(
            'owner',
            request(path.join(workspace, 'missing-workspace'), { targets: [insideFile] }),
            () => undefined
        );
        expect(missingWorkspace.ok).toBe(false);

        expect(spawnSpy).not.toHaveBeenCalled();
        expect(fs.readdirSync(tempRoot)).toEqual([]);
    });

    runnableIt('allows discovering tests from the workspace root target', async () => {
        const workspace = tempDir();
        writeFile(workspace, 'tests/test_root.py', 'def test_root():\n    assert True\n');
        const tempRoot = tempDir('nuke-pytest-temp-');
        const service = new PythonPytestService({
            lookup: createLookup(PYTHON as string),
            tempRoot,
            shutdownGraceMs: 300
        });
        const result = await service.discover('owner', request(workspace, { targets: ['.'] }), () => undefined);
        expect(result.ok).toBe(true);
        expect(result.tests.map((test) => test.nodeId)).toContain('tests/test_root.py::test_root');
        expect(fs.readdirSync(tempRoot)).toEqual([]);
    });

    runnableIt('rejects stale targets before creating temp files or spawning', async () => {
        const workspace = tempDir();
        const file = writeFile(workspace, 'test_ok.py', 'def test_ok():\n    assert True\n');
        const tempRoot = tempDir('nuke-pytest-temp-');
        const spawnSpy = vi.fn();
        const service = new PythonPytestService({
            lookup: createLookup(PYTHON as string, { error: 'staleTarget' }),
            spawn: spawnSpy as never,
            tempRoot
        });
        const result = await service.run('owner', request(workspace, { targets: [file] }), () => undefined);
        expect(result.ok).toBe(false);
        expect(result.error).toMatch(/changed|stale/i);
        expect(spawnSpy).not.toHaveBeenCalled();
        expect(fs.readdirSync(tempRoot)).toEqual([]);
    });

    runnableIt('cleans temp files and returns a structured error when spawn fails', async () => {
        const workspace = tempDir();
        const file = writeFile(workspace, 'test_ok.py', 'def test_ok():\n    assert True\n');
        const tempRoot = tempDir('nuke-pytest-temp-');
        const service = new PythonPytestService({
            lookup: createLookup(PYTHON as string),
            spawn: vi.fn(() => {
                throw new Error('secret executable /secret/python');
            }) as never,
            tempRoot
        });
        const result = await service.run('owner', request(workspace, { targets: [file] }), () => undefined);
        expect(result.ok).toBe(false);
        expect(result.error).toBeTruthy();
        expect(result.error).not.toContain('/secret');
        expect(fs.readdirSync(tempRoot)).toEqual([]);
    });

    it('parses bounded JSONL event files and skips malformed lines', async () => {
        const { parsePytestEventFile } = await import('./python-pytest-service');
        const events = parsePytestEventFile('{"type":"passed"}\nnot-json\n[]\n{"type":"failed"}\n', 10);
        expect(events).toEqual([{ type: 'passed' }, { type: 'failed' }]);
        const capped = parsePytestEventFile('{"type":"passed"}\n{"type":"failed"}\n', 1);
        expect(capped).toEqual([{ type: 'passed' }]);
    });
});

function secondResultStillRunning(promise: Promise<unknown>): boolean {
    let settled = false;
    void promise.then(() => {
        settled = true;
    });
    // A microtask has not run synchronously, and even after settling the second
    // owner's job is only cancelled later; this helper is called before disposing
    // owner-b, so the job has produced no cancellation yet.
    return !settled;
}
