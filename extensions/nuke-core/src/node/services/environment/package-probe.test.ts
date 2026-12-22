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

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EnvironmentService } from './environment-service';
import * as probes from './utils/probe';

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
});

describe('asynchronous package checks', () => {
    it('limits native imports across callers and releases slots on failure', async () => {
        let running = 0;
        let peak = 0;
        const run = vi.spyOn(probes, 'runProbe').mockImplementation(async (_, args) => {
            peak = Math.max(peak, ++running);
            await new Promise<void>((resolve) => setImmediate(resolve));
            running--;
            if (args[2] === 'broken') {
                throw new Error('import exited');
            }
            return args[2] === 'badOutput' ? 'unrelated output' : 'NUKE_PACKAGE_RESULT="2.1"';
        });
        const service = new EnvironmentService();
        const [a, b] = await Promise.all([
            service.checkPackages([{ name: 'broken' }, { name: 'ok' }, { name: 'badOutput' }], 'python'),
            service.checkPackages([{ name: 'ok' }, { name: 'other' }], 'different-python')
        ]);
        expect(peak).toBe(2);
        expect(run).toHaveBeenCalledTimes(5);
        expect(a.missing).toEqual(['broken', 'badOutput']);
        expect(b.versions).toEqual({ ok: '2.1', other: '2.1' });
    });

    it('shares pending versions but applies each caller’s constraints and rechecks after completion', async () => {
        const run = vi.spyOn(probes, 'runProbe').mockResolvedValue('NUKE_PACKAGE_RESULT="2.1"');
        const service = new EnvironmentService();
        const [older, newer] = await Promise.all([
            service.checkPackages([{ name: 'sample', minVersion: '3' }], 'python'),
            service.checkPackages([{ name: 'sample', maxVersion: '2.1' }], 'python')
        ]);
        expect(run).toHaveBeenCalledTimes(1);
        expect(older.available).toBe(false);
        expect(older.versionMismatches).toEqual([{ name: 'sample', found: '2.1', required: '>=3' }]);
        expect(newer.available).toBe(true);
        expect(newer.versionWarnings).toEqual([{ name: 'sample', found: '2.1', supported: '<2.1' }]);
        run.mockResolvedValue('NUKE_PACKAGE_RESULT="3.0"');
        expect((await service.checkPackages([{ name: 'sample' }], 'python')).versions.sample).toBe('3.0');
        expect(run).toHaveBeenCalledTimes(2);
    });

    it('isolates in-flight versions by submodule and invalidates them when the configuration changes', async () => {
        const run = vi.spyOn(probes, 'runProbe').mockResolvedValue('NUKE_PACKAGE_RESULT="1"');
        const service = new EnvironmentService();
        const pkg = { name: 'example', submodule: 'data' };
        const first = service.checkPackages([pkg], 'python');
        const different = service.checkPackages([{ name: 'example' }], 'python');
        service.setConfig({ pythonPath: 'python' });
        run.mockResolvedValue('NUKE_PACKAGE_RESULT="2"');
        const current = service.checkPackages([pkg], 'python');
        expect((await first).versions.example).toBe('1');
        expect((await different).versions.example).toBe('1');
        expect((await current).versions.example).toBe('2');
        expect(run).toHaveBeenCalledTimes(3);
    });

    it('lets the event loop run while Python imports and preserves metadata, unknown versions and optional dependencies', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke probe '));
        try {
            vi.stubEnv('PYTHONPATH', dir);
            fs.mkdirSync(path.join(dir, 'probe_fixture'));
            fs.writeFileSync(path.join(dir, 'probe_fixture', '__init__.py'), '');
            fs.writeFileSync(
                path.join(dir, 'probe_fixture', 'data.py'),
                `
from pathlib import Path
import time
print("noisy import")
ready = Path(__file__).parent.parent / "ready"
deadline = time.monotonic() + 3
while not ready.exists() and time.monotonic() < deadline:
    time.sleep(0.01)
__version__ = "1.2" if ready.exists() else "blocked"
`
            );
            const dist = path.join(dir, 'probe_metadata-4.1.dist-info');
            fs.mkdirSync(dist);
            fs.writeFileSync(path.join(dist, 'METADATA'), 'Metadata-Version: 2.1\nName: probe-metadata\nVersion: 4.1\n');
            const service = new EnvironmentService();
            const pending = service.checkPackages(
                [
                    { name: 'probe_fixture', submodule: 'data' },
                    { name: 'probe-metadata' },
                    { name: 'sys', minVersion: '1' },
                    { name: 'nonexistent_nuke_probe_optional', required: false },
                    { name: 'nonexistent_nuke_probe_required' }
                ],
                process.platform === 'win32' ? 'python' : 'python3'
            );
            await new Promise<void>((resolve) => setImmediate(resolve));
            fs.writeFileSync(path.join(dir, 'ready'), '');
            const result = await pending;
            expect(result.versions).toEqual({ probe_fixture: '1.2', 'probe-metadata': '4.1', sys: 'installed (version unknown)' });
            expect(result.missing).toEqual(['nonexistent_nuke_probe_required']);
            expect(result.versionMismatches).toEqual([]);
            expect(result.available).toBe(false);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
