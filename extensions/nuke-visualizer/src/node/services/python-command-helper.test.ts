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

import { describe, expect, it, vi } from 'vitest';
import { PythonCommandHelper } from './python-command-helper';

// Use the test runner's interpreter so these exercise real child processes on every platform.
function helper(command = process.execPath): PythonCommandHelper {
    const instance = new PythonCommandHelper();
    vi.spyOn(instance, 'detectPython').mockResolvedValue({ command });
    return instance;
}

describe('Visualizer script execution', () => {
    it('services the event loop while a script is running and preserves literal arguments', async () => {
        const service = helper();
        const arg = 'a path with spaces & $symbols';
        const pending = service.executeScriptJson('-e', [
            'setTimeout(() => console.log(JSON.stringify([process.argv[1], process.env.PYTHONUNBUFFERED])), 50)',
            arg
        ]);
        const first = await Promise.race([pending, new Promise((resolve) => setImmediate(() => resolve('tick')))]);
        expect(first).toBe('tick');
        await expect(pending).resolves.toEqual([arg, '1']);
    });

    it('keeps both output streams and the exit code for plugin failures', async () => {
        const result = await helper().executeScript(
            '-e',
            ['console.log(JSON.stringify({error: process.env.REASON})); console.error("warning"); process.exitCode = 7'],
            { env: { ...process.env, REASON: 'missing file' } }
        );
        expect(result.status).toBe(7);
        expect(JSON.parse(result.stdout)).toEqual({ error: 'missing file' });
        expect(result.stderr.trim()).toBe('warning');
    });

    it('returns null status on launch failure, timeout and output overflow', async () => {
        const service = helper();
        expect((await helper('missing-visualizer-interpreter').executeScript('server.py', [])).status).toBeNull();
        expect((await service.executeScript('-e', ['setInterval(() => {}, 1000)'], { timeout: 100 })).status).toBeNull();
        const overflow = await service.executeScript('-e', ['console.log("x".repeat(4096))'], { maxBuffer: 256 });
        expect(overflow.status).toBeNull();
        expect(overflow.stdout.length).toBeLessThanOrEqual(256);
    });

    it('runs queued scripts in order and continues after a rejected launch', async () => {
        const service = helper();
        const completed: string[] = [];
        const first = service.executeScript('-e', ['setTimeout(() => {}, 100)']).then(() => completed.push('first'));
        const invalid = service.executeScript('-e', ['\0']).catch(() => completed.push('invalid'));
        const last = service.executeScript('-e', ['console.log("last")']).then((result) => completed.push(result.stdout.trim()));
        await Promise.all([first, invalid, last]);
        expect(completed).toEqual(['first', 'invalid', 'last']);
    });
});
