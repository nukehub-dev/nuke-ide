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
import { PYTHON_TOOL_LIMITS } from '../common/nuke-python-protocol';
import { normalizeRuffDiagnostics, PythonRuffService } from './python-ruff-service';
import { PythonTargetLookup } from './python-target-lookup';

function findBinary(candidates: (string | undefined)[], args: string[]): string | undefined {
    for (const candidate of candidates) {
        if (!candidate) {
            continue;
        }
        if (candidate.includes(path.sep) && !fs.existsSync(candidate)) {
            continue;
        }
        const probe = spawnSync(candidate, args, { encoding: 'utf8' });
        if (probe.status === 0) {
            return candidate;
        }
    }
    return undefined;
}

const RUFF = findBinary([process.env.NUKE_RUFF_PATH, path.resolve(__dirname, '../../../../.venv/bin/ruff'), 'ruff'], ['--version']);
const PYTHON = findBinary([process.env.NUKE_TEST_PYTHON, 'python3', 'python'], ['-c', 'import sys']) ?? 'python3';
const ruffIt = RUFF ? it : it.skip;

function createLookup(executable: string, error?: 'staleTarget' | 'unavailableTarget'): PythonTargetLookup {
    const resolution: PythonTargetResolution = error
        ? {
              error,
              message: error === 'staleTarget' ? 'Python target changed since it was selected.' : 'Python target is not available.'
          }
        : {
              target: { id: 'py-target', kind: 'venv', displayName: 'Test Python', revision: 'rev-1' },
              launch: {
                  targetId: 'py-target',
                  revision: 'rev-1',
                  executable,
                  kind: 'venv',
                  cwdPolicy: 'document',
                  environment: { PATH: process.env.PATH ?? '' }
              }
          };
    return { resolveExactTarget: vi.fn(async () => resolution) };
}

const tempDirs: string[] = [];
function tempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-python-ruff-test-'));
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

describe('PythonRuffService', () => {
    it('rejects stale/unavailable targets before spawning', async () => {
        const spawnSpy = vi.fn();
        for (const error of ['staleTarget', 'unavailableTarget'] as const) {
            const service = new PythonRuffService({
                lookup: createLookup('/nonexistent/python', error),
                ruffBinary: RUFF ?? 'ruff',
                spawn: spawnSpy as never
            });
            const formatted = await service.format({
                targetId: 'py-target',
                targetRevision: 'rev-1',
                source: 'x=1\n',
                filePath: '/workspace/a.py',
                cwd: tempDir()
            });
            expect(formatted.ok).toBe(false);
            expect(formatted.changed).toBe(false);
            expect(formatted.source).toBeUndefined();
            expect(formatted.error).toBeTruthy();
            const linted = await service.lint({
                targetId: 'py-target',
                targetRevision: 'rev-1',
                source: 'import os\n',
                filePath: '/workspace/a.py',
                cwd: tempDir()
            });
            expect(linted.ok).toBe(false);
            expect(linted.diagnostics).toEqual([]);
            expect(linted.error).toBeTruthy();
        }
        expect(spawnSpy).not.toHaveBeenCalled();
    });

    it('returns structured errors when spawning Ruff fails', async () => {
        const spawnSpy = vi.fn(() => {
            throw new Error('secret /opt/secret/ruff');
        });
        const service = new PythonRuffService({
            lookup: createLookup('/nonexistent/python'),
            ruffBinary: '/opt/secret/ruff',
            spawn: spawnSpy as never
        });
        const formatted = await service.format({
            targetId: 'py-target',
            targetRevision: 'rev-1',
            source: 'x=1\n',
            cwd: tempDir()
        });
        expect(formatted.ok).toBe(false);
        expect(formatted.changed).toBe(false);
        expect(formatted.source).toBeUndefined();
        expect(formatted.error).toBeTruthy();
        expect(formatted.error).not.toContain('/opt/secret');
        const linted = await service.lint({
            targetId: 'py-target',
            targetRevision: 'rev-1',
            source: 'import os\n',
            cwd: tempDir()
        });
        expect(linted.ok).toBe(false);
        expect(linted.diagnostics).toEqual([]);
        expect(linted.error).toBeTruthy();
        expect(spawnSpy).toHaveBeenCalled();
    });

    it('rejects oversized source and invalid cwd without spawning', async () => {
        const spawnSpy = vi.fn();
        const service = new PythonRuffService({
            lookup: createLookup('/nonexistent/python'),
            ruffBinary: RUFF ?? 'ruff',
            spawn: spawnSpy as never
        });
        const large = await service.format({
            targetId: 'py-target',
            targetRevision: 'rev-1',
            source: 'x'.repeat(PYTHON_TOOL_LIMITS.maxSourceBytes + 1),
            cwd: tempDir()
        });
        expect(large.ok).toBe(false);
        expect(large.source).toBeUndefined();
        const badCwd = await service.lint({
            targetId: 'py-target',
            targetRevision: 'rev-1',
            source: 'x = 1\n',
            cwd: path.join(tempDir(), 'missing')
        });
        expect(badCwd.ok).toBe(false);
        expect(badCwd.diagnostics).toEqual([]);
        expect(spawnSpy).not.toHaveBeenCalled();
    });

    ruffIt('formats changed and unchanged source via stdin with shell disabled', async () => {
        const dir = tempDir();
        const filePath = path.join(dir, 'sample.py');
        const calls: { args: string[]; options: SpawnOptions }[] = [];
        const spawnSpy = vi.fn((command: string, args: string[], options: SpawnOptions): ChildProcess => {
            calls.push({ args, options });
            return nodeSpawn(command, args, options);
        });
        const service = new PythonRuffService({
            lookup: createLookup(PYTHON),
            ruffBinary: RUFF as string,
            spawn: spawnSpy as never
        });
        const changed = await service.format({
            targetId: 'py-target',
            targetRevision: 'rev-1',
            source: 'x=1\n',
            filePath,
            cwd: dir
        });
        expect(changed.ok).toBe(true);
        expect(changed.changed).toBe(true);
        expect(changed.source).toBe('x = 1\n');
        expect(calls[0].args).toEqual(['format', '--stdin-filename', filePath, '-']);
        expect(calls[0].options.shell).toBe(false);
        expect(calls[0].options.cwd).toBe(fs.realpathSync(dir));
        expect(fs.existsSync(filePath)).toBe(false);

        const unchanged = await service.format({
            targetId: 'py-target',
            targetRevision: 'rev-1',
            source: 'x = 1\n',
            filePath,
            cwd: dir
        });
        expect(unchanged).toEqual({ ok: true, changed: false, source: 'x = 1\n' });
    });

    ruffIt('leaves source/output undefined on syntax errors and never rewrites files', async () => {
        const dir = tempDir();
        const filePath = path.join(dir, 'broken.py');
        fs.writeFileSync(filePath, 'original file content\n', 'utf8');
        const service = new PythonRuffService({ lookup: createLookup(PYTHON), ruffBinary: RUFF as string });
        const result = await service.format({
            targetId: 'py-target',
            targetRevision: 'rev-1',
            source: 'def broken(:\n    pass\n',
            filePath,
            cwd: dir
        });
        expect(result.ok).toBe(false);
        expect(result.changed).toBe(false);
        expect(result.source).toBeUndefined();
        expect(result.error).toBeTruthy();
        expect(fs.readFileSync(filePath, 'utf8')).toBe('original file content\n');
    });

    ruffIt('lints stdin into 1-based diagnostics with codes and ranges', async () => {
        const dir = tempDir();
        const filePath = path.join(dir, 'sample.py');
        const service = new PythonRuffService({ lookup: createLookup(PYTHON), ruffBinary: RUFF as string });
        const linted = await service.lint({
            targetId: 'py-target',
            targetRevision: 'rev-1',
            source: 'import os\n',
            filePath,
            cwd: dir
        });
        expect(linted.ok).toBe(true);
        expect(linted.error).toBeUndefined();
        expect(linted.diagnostics.length).toBeGreaterThan(0);
        const first = linted.diagnostics[0];
        expect(first.code).toBe('F401');
        expect(first.line).toBe(1);
        expect(first.column).toBe(8);
        expect(first.endLine).toBe(1);
        expect(first.endColumn).toBe(10);
        expect(first.severity).toBe('error');
        expect(first.message).toContain('os');
        expect(fs.existsSync(filePath)).toBe(false);

        const clean = await service.lint({
            targetId: 'py-target',
            targetRevision: 'rev-1',
            source: 'x = 1\n',
            filePath,
            cwd: dir
        });
        expect(clean).toEqual({ ok: true, diagnostics: [] });
    });

    ruffIt('respects NUKE_RUFF_PATH and reports invalid pyproject.toml without rewriting it', async () => {
        const dir = tempDir();
        const pyproject = path.join(dir, 'pyproject.toml');
        const configText = '[tool.ruff]\nline-length = "not-a-number"\n';
        fs.writeFileSync(pyproject, configText, 'utf8');
        const service = new PythonRuffService({
            lookup: createLookup(PYTHON),
            env: { ...process.env, NUKE_RUFF_PATH: RUFF as string }
        });
        const result = await service.format({
            targetId: 'py-target',
            targetRevision: 'rev-1',
            source: 'x=1\n',
            filePath: path.join(dir, 'sample.py'),
            cwd: dir
        });
        expect(result.ok).toBe(false);
        expect(result.changed).toBe(false);
        expect(result.source).toBeUndefined();
        expect(result.error).toBeTruthy();
        expect(fs.readFileSync(pyproject, 'utf8')).toBe(configText);
    });

    it('normalizes Ruff diagnostic severity and validates bounds', () => {
        const diagnostics = normalizeRuffDiagnostics([
            {
                code: 'F401',
                message: 'unused import',
                location: { row: 2, column: 3 },
                end_location: { row: 2, column: 6 }
            },
            { code: 'W291', message: 'trailing whitespace', location: { row: 1, column: 1 }, end_location: { row: 1, column: 0 } },
            { code: 'I001', message: 'sort imports', location: { row: 3, column: 4 }, end_location: { row: 2, column: 1 } },
            'invalid entry'
        ]);
        expect(diagnostics).toBeDefined();
        expect(diagnostics![0]).toMatchObject({ line: 2, column: 3, endLine: 2, endColumn: 6, severity: 'error', code: 'F401' });
        expect(diagnostics![1]).toMatchObject({ line: 1, column: 1, endLine: 1, endColumn: 1, severity: 'warning', code: 'W291' });
        expect(diagnostics![2]).toMatchObject({ line: 3, column: 4, endLine: 3, endColumn: 4, severity: 'info', code: 'I001' });
        expect(diagnostics).toHaveLength(3);
        expect(normalizeRuffDiagnostics({})).toBeUndefined();
    });
});
