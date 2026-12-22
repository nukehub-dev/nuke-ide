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

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execute = promisify(execFile);

/** Run a read-only discovery command without blocking the backend or waiting forever on a broken environment. */
export async function runProbe(command: string, args: string[], windowsVerbatimArguments = false): Promise<string> {
    const { stdout } = await execute(command, args, {
        encoding: 'utf8',
        windowsHide: true,
        windowsVerbatimArguments,
        timeout: 30_000,
        killSignal: 'SIGKILL'
    });
    return stdout.trim();
}

/** Windows conda and pyenv can be batch shims. Only allow simple tool arguments through cmd, never Python code. */
export function runToolProbe(command: string, args: string[]): Promise<string> {
    if (process.platform === 'win32' && (command === 'pyenv' || /\.(bat|cmd)$/i.test(command))) {
        if (/["%&|<>^!\r\n]/.test(command) || !args.every((arg) => /^[\w.+-]+$/.test(arg))) {
            throw new Error('Invalid batch tool command or argument');
        }
        // /s strips the outer pair. Keep the path quoted even when it contains spaces.
        return runProbe('cmd.exe', ['/d', '/s', '/c', `""${command}" ${args.join(' ')}"`], true);
    }
    return runProbe(command, args);
}
