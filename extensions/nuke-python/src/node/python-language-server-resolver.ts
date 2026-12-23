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
 * Safe resolution of a Python language server executable.
 *
 * The frontend never supplies interpreter paths, environment variables or
 * startup arguments. A configured server path is validated as an absolute
 * existing file; otherwise an optional `basedpyright-langserver` installed in
 * the exact target interpreter directory is accepted only after realpath
 * containment. Spawning always uses shell-free structured argv.
 *
 * @module nuke-python/node
 */

import * as fs from 'fs';
import * as path from 'path';
import { isPathInside, realpathDirectory, realpathFile } from './python-process-utils';

export type PythonLanguageServerCommandSource = 'configured' | 'target';

export interface PythonLanguageServerCommand {
    command: string;
    args: string[];
    /** True when the command is a Node script launched with the IDE's Node runtime. */
    nodeMode: boolean;
    source: PythonLanguageServerCommandSource;
}

export type PythonLanguageServerResolution =
    | { ok: true; spec: PythonLanguageServerCommand }
    | {
          ok: false;
          reason: 'configuredPathInvalid' | 'targetNotAbsolute' | 'notFound' | 'outsideTarget' | 'notExecutable' | 'unsupportedLauncher';
      };

export interface ResolvePythonLanguageServerOptions {
    configuredPath?: string;
    targetExecutable: string;
    targetEnvPath?: string;
    platform?: NodeJS.Platform;
    processExecPath?: string;
}

const NODE_SCRIPT_EXTENSIONS = new Set(['.js', '.cjs', '.mjs']);
const SHELL_LAUNCHER_EXTENSIONS = new Set(['.cmd', '.bat']);
const MAX_CONFIGURED_PATH_LENGTH = 4096;

function isNodeScript(filePath: string): boolean {
    return NODE_SCRIPT_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

function isShellLauncher(filePath: string): boolean {
    return SHELL_LAUNCHER_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

function hasControlCharacters(value: string): boolean {
    return /[\u0000-\u001f\u007f]/.test(value);
}

async function isExecutableFile(filePath: string): Promise<boolean> {
    try {
        const stat = await fs.promises.stat(filePath);
        if (!stat.isFile()) {
            return false;
        }
        await fs.promises.access(filePath, fs.constants.X_OK);
        return true;
    } catch {
        return false;
    }
}

function buildScriptSpec(
    realFile: string,
    source: PythonLanguageServerCommandSource,
    platform: NodeJS.Platform,
    processExecPath?: string
): PythonLanguageServerCommand | undefined {
    if (isNodeScript(realFile)) {
        return {
            command: processExecPath || process.execPath,
            args: [realFile, '--stdio'],
            nodeMode: true,
            source
        };
    }
    if (platform === 'win32' && isShellLauncher(realFile)) {
        return undefined;
    }
    return {
        command: realFile,
        args: ['--stdio'],
        nodeMode: false,
        source
    };
}

async function resolveConfiguredPath(
    configuredPath: string,
    platform: NodeJS.Platform,
    processExecPath?: string
): Promise<PythonLanguageServerResolution> {
    const candidate = configuredPath.trim();
    if (
        candidate.length === 0 ||
        candidate.length > MAX_CONFIGURED_PATH_LENGTH ||
        hasControlCharacters(candidate) ||
        !path.isAbsolute(candidate)
    ) {
        return { ok: false, reason: 'configuredPathInvalid' };
    }
    const realFile = await realpathFile(candidate);
    if (!realFile) {
        return { ok: false, reason: 'configuredPathInvalid' };
    }
    if (platform === 'win32' && isShellLauncher(realFile)) {
        return { ok: false, reason: 'unsupportedLauncher' };
    }
    if (!isNodeScript(realFile) && platform !== 'win32' && !(await isExecutableFile(realFile))) {
        return { ok: false, reason: 'configuredPathInvalid' };
    }
    const spec = buildScriptSpec(realFile, 'configured', platform, processExecPath);
    if (!spec) {
        return { ok: false, reason: 'unsupportedLauncher' };
    }
    return { ok: true, spec };
}

async function resolveTargetInstalledServer(
    targetExecutable: string,
    targetEnvPath: string | undefined,
    platform: NodeJS.Platform,
    processExecPath?: string
): Promise<PythonLanguageServerResolution> {
    if (
        typeof targetExecutable !== 'string' ||
        targetExecutable.length === 0 ||
        hasControlCharacters(targetExecutable) ||
        !path.isAbsolute(targetExecutable)
    ) {
        return { ok: false, reason: 'targetNotAbsolute' };
    }
    const executableDir = path.dirname(targetExecutable);
    const realDir = await realpathDirectory(executableDir);
    if (!realDir) {
        return { ok: false, reason: 'notFound' };
    }
    const allowedRoots: string[] = [realDir];
    if (typeof targetEnvPath === 'string' && path.isAbsolute(targetEnvPath)) {
        const realEnvRoot = await realpathDirectory(targetEnvPath);
        if (realEnvRoot) {
            allowedRoots.push(realEnvRoot);
        }
    }
    const names =
        platform === 'win32'
            ? ['basedpyright-langserver.exe', 'basedpyright-langserver.cmd', 'basedpyright-langserver.bat']
            : ['basedpyright-langserver'];
    let sawOutside = false;
    let sawNonExecutable = false;
    let sawUnsupportedLauncher = false;
    for (const name of names) {
        const candidate = path.join(executableDir, name);
        const realFile = await realpathFile(candidate);
        if (!realFile) {
            continue;
        }
        const contained = allowedRoots.some((root) => isPathInside(root, realFile));
        if (!contained) {
            sawOutside = true;
            continue;
        }
        if (platform === 'win32' && isShellLauncher(realFile)) {
            sawUnsupportedLauncher = true;
            continue;
        }
        if (platform !== 'win32' && !isNodeScript(realFile) && !(await isExecutableFile(realFile))) {
            sawNonExecutable = true;
            continue;
        }
        const spec = buildScriptSpec(realFile, 'target', platform, processExecPath);
        if (!spec) {
            sawUnsupportedLauncher = true;
            continue;
        }
        return { ok: true, spec };
    }
    if (sawOutside) {
        return { ok: false, reason: 'outsideTarget' };
    }
    if (sawUnsupportedLauncher) {
        return { ok: false, reason: 'unsupportedLauncher' };
    }
    if (sawNonExecutable) {
        return { ok: false, reason: 'notExecutable' };
    }
    return { ok: false, reason: 'notFound' };
}

/**
 * Resolve an explicitly configured server (IDE/user-owned) first, otherwise
 * an optional target-installed `basedpyright-langserver` next to the
 * interpreter. Never searches `PATH` and never accepts relative paths.
 */
export async function resolvePythonLanguageServerCommand(
    options: ResolvePythonLanguageServerOptions
): Promise<PythonLanguageServerResolution> {
    const platform = options.platform ?? process.platform;
    const explicit = typeof options.configuredPath === 'string' ? options.configuredPath.trim() : '';
    if (explicit.length > 0) {
        return resolveConfiguredPath(explicit, platform, options.processExecPath);
    }
    return resolveTargetInstalledServer(options.targetExecutable, options.targetEnvPath, platform, options.processExecPath);
}
