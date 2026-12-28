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
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { describe, expect, it, vi } from 'vitest';
import * as path from 'path';
import { PackageService } from './package-service';

function fixture(uv?: string) {
    return Object.assign(new PackageService(), {
        environmentService: { getConfig: () => ({ condaEnv: 'workspace-default' }) },
        condaResolver: { getBestCommand: vi.fn(async () => ({ cmd: 'mamba' })) },
        uvResolver: { findUvExe: vi.fn(async () => uv) }
    }) as unknown as PackageService;
}

describe('explicit package install destinations', () => {
    const prefix = path.resolve('envs', 'my study');
    const executable = path.join(prefix, 'bin', 'python');
    it.each([executable, path.join(prefix, 'python.exe')])(
        'pins Conda to the prefix of %s even with another workspace selection',
        async (pythonPath) => {
            const { command } = await fixture().prepareInstallPackagesCommand({ packages: ['ipykernel'], pythonPath, useConda: true });
            expect(command).toContain(`--prefix "${prefix}"`);
            expect(command).not.toContain('workspace-default');
        }
    );
    it('uses the selected interpreter through uv and pip even outside the workspace', async () => {
        const options = { packages: ['ipykernel'], pythonPath: executable };
        expect((await fixture('uv').prepareInstallPackagesCommand(options)).command).toContain(
            `pip install --python "${executable}" ipykernel`
        );
        expect((await fixture().prepareInstallPackagesCommand(options)).command).toBe(`"${executable}" -m pip install ipykernel`);
    });
    it('quotes version bounds that a shell would treat as redirection', async () => {
        const options = { packages: ['ipykernel>=6.29,<8'], pythonPath: executable };
        expect((await fixture('uv').prepareInstallPackagesCommand(options)).command).toContain('"ipykernel>=6.29,<8"');
        expect((await fixture().prepareInstallPackagesCommand({ ...options, useConda: true })).command).toContain('"ipykernel>=6.29,<8"');
    });
    it('refuses paths that would split terminal arguments', async () => {
        await expect(
            fixture('uv').prepareInstallPackagesCommand({ packages: ['ipykernel'], pythonPath: executable + '"' })
        ).rejects.toThrow(/path/);
    });
});
