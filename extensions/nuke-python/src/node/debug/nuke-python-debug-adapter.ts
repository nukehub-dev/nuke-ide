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
 * Nuke-owned debug adapter contribution for Python.
 *
 * Uses debugpy's stdio DAP adapter (`python -m debugpy.adapter`) inside the
 * explicitly selected Core target. The target is resolved backend-side from
 * opaque target id + revision; any frontend-supplied `python` field is
 * overwritten with the verified launch executable and ignored as input.
 *
 * @module nuke-python/node/debug
 */

import * as fs from 'fs';
import * as path from 'path';
import { inject, injectable } from '@theia/core/shared/inversify';
import type { IJSONSchema, IJSONSchemaSnippet } from '@theia/core/lib/common/json-schema';
import type { DebugConfiguration } from '@theia/debug/lib/common/debug-configuration';
import type { DebugAdapterContribution, DebugAdapterExecutable } from '@theia/debug/lib/common/debug-model';
import type { PythonTargetListResult, PythonTargetRef, PythonTargetResolution } from 'nuke-core/lib/common/python-target-protocol';
import { PythonTargetService } from 'nuke-core/lib/node/services';
import { NUKE_PYTHON_DEBUG_TYPE, NUKE_PYTHON_DEBUG_LABEL } from '../../common/nuke-python-debug';

export { NUKE_PYTHON_DEBUG_TYPE, NUKE_PYTHON_DEBUG_LABEL };

/** Backend target lookup accepted by the debug contribution. */
export interface NukePythonDebugTargetLookup {
    listTargets(options?: { searchWorkspace?: boolean }): Promise<PythonTargetListResult>;
    resolveTarget(targetId: string): Promise<PythonTargetResolution>;
    resolveExactTarget(targetId: string, revision: string): Promise<PythonTargetResolution>;
}

const DEBUG_CONSOLE_VALUES = new Set(['internalConsole', 'integratedTerminal', 'externalTerminal']);
const ACTIVATION_ENV_KEYS = ['PATH', 'Path', 'VIRTUAL_ENV', 'CONDA_PREFIX'];

function sanitizeArgs(value: unknown): string[] | undefined {
    if (value === undefined) {
        return [];
    }
    if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
        return undefined;
    }
    return value.slice(0, 256) as string[];
}

function sanitizeEnv(value: unknown): Record<string, string | null> | undefined {
    if (value === undefined) {
        return {};
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return undefined;
    }
    const result: Record<string, string | null> = {};
    for (const [key, entry] of Object.entries(value)) {
        if (!key || (typeof entry !== 'string' && entry !== null)) {
            return undefined;
        }
        result[key] = entry;
    }
    return result;
}

function sanitizeDebugOptions(value: unknown): string[] {
    if (!Array.isArray(value)) {
        return [];
    }
    return value.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0).slice(0, 64);
}

interface ResolvedDebugTarget {
    readonly target: PythonTargetRef;
    readonly executable: string;
    readonly environment: Record<string, string>;
}

function activationEnv(environment: Record<string, string>): Record<string, string> {
    const result: Record<string, string> = {};
    for (const key of ACTIVATION_ENV_KEYS) {
        if (typeof environment[key] === 'string' && environment[key].length > 0) {
            result[key] = environment[key];
        }
    }
    return result;
}

@injectable()
export class NukePythonDebugAdapterContribution implements DebugAdapterContribution {
    readonly type = NUKE_PYTHON_DEBUG_TYPE;
    readonly label = NUKE_PYTHON_DEBUG_LABEL;
    readonly languages = ['python'];

    constructor(@inject(PythonTargetService) protected readonly targets: NukePythonDebugTargetLookup) {}

    getSchemaAttributes(): IJSONSchema[] {
        return [
            {
                type: 'object',
                title: NUKE_PYTHON_DEBUG_LABEL,
                properties: {
                    type: { type: 'string', enum: [NUKE_PYTHON_DEBUG_TYPE] },
                    request: { type: 'string', enum: ['launch'], default: 'launch' },
                    name: { type: 'string' },
                    program: { type: 'string', description: 'Python file to debug.' },
                    args: { type: 'array', items: { type: 'string' }, default: [] },
                    cwd: { type: 'string', description: 'Working directory; defaults to the program directory.' },
                    targetId: { type: 'string', description: 'Optional Core Python target id; defaults to the selected environment.' },
                    targetRevision: { type: 'string', description: 'Optional Core Python target revision paired with targetId.' },
                    justMyCode: { type: 'boolean', default: true },
                    console: {
                        type: 'string',
                        enum: ['internalConsole', 'integratedTerminal', 'externalTerminal'],
                        default: 'internalConsole'
                    },
                    env: { type: 'object' }
                },
                required: ['type', 'request', 'name', 'program']
            }
        ];
    }

    getConfigurationSnippets(): IJSONSchemaSnippet[] {
        return [
            {
                label: 'Nuke Python: Debug Current File',
                description: 'Debug the current Python file with the selected Core target and debugpy.',
                body: {
                    type: NUKE_PYTHON_DEBUG_TYPE,
                    request: 'launch',
                    name: 'Python: Debug Current File',
                    program: '${file}',
                    justMyCode: true,
                    console: 'internalConsole'
                }
            }
        ];
    }

    async provideDebugConfigurations(workspaceFolderUri?: string): Promise<DebugConfiguration[]> {
        void workspaceFolderUri;
        return [
            {
                type: NUKE_PYTHON_DEBUG_TYPE,
                request: 'launch',
                name: 'Python: Debug Current File',
                program: '${file}',
                justMyCode: true,
                console: 'internalConsole'
            }
        ];
    }

    async resolveDebugConfiguration(config: DebugConfiguration, workspaceFolderUri?: string): Promise<DebugConfiguration> {
        void workspaceFolderUri;
        return config && config.type === NUKE_PYTHON_DEBUG_TYPE ? { ...config } : config;
    }

    async resolveDebugConfigurationWithSubstitutedVariables(
        config: DebugConfiguration,
        workspaceFolderUri?: string
    ): Promise<DebugConfiguration> {
        void workspaceFolderUri;
        if (!config || config.type !== NUKE_PYTHON_DEBUG_TYPE) {
            return config;
        }
        if (config.request !== 'launch') {
            throw new Error('Nuke Python debugging supports launch configurations only.');
        }
        const resolvedTarget = await this.resolveTarget(config);
        const rawProgram = typeof config.program === 'string' ? config.program.trim() : '';
        if (!rawProgram) {
            throw new Error('Nuke Python debug configuration requires "program".');
        }
        if (!path.isAbsolute(rawProgram)) {
            throw new Error('Nuke Python debug program must be an absolute path after variable substitution.');
        }
        let programStat: fs.Stats;
        try {
            programStat = await fs.promises.stat(rawProgram);
        } catch {
            throw new Error('Nuke Python debug program is unavailable.');
        }
        if (!programStat.isFile()) {
            throw new Error('Nuke Python debug program is not a file.');
        }
        const args = sanitizeArgs(config.args);
        if (!args) {
            throw new Error('Nuke Python debug arguments must be an array of strings.');
        }
        const envInput = sanitizeEnv(config.env);
        if (!envInput) {
            throw new Error('Nuke Python debug environment must contain string or null values.');
        }
        const rawCwd = typeof config.cwd === 'string' && config.cwd.trim().length > 0 ? config.cwd.trim() : path.dirname(rawProgram);
        if (!path.isAbsolute(rawCwd)) {
            throw new Error('Nuke Python debug working directory must be an absolute path.');
        }
        let cwdStat: fs.Stats;
        try {
            cwdStat = await fs.promises.stat(rawCwd);
        } catch {
            throw new Error('Nuke Python debug working directory is unavailable.');
        }
        if (!cwdStat.isDirectory()) {
            throw new Error('Nuke Python debug working directory is not a directory.');
        }
        const consoleMode =
            typeof config.console === 'string' && DEBUG_CONSOLE_VALUES.has(config.console) ? config.console : 'internalConsole';
        const env: Record<string, string | null> = {
            ...envInput,
            ...activationEnv(resolvedTarget.environment)
        };
        const debugOptions = sanitizeDebugOptions(config.debugOptions);
        const resolved: DebugConfiguration = {
            ...config,
            type: NUKE_PYTHON_DEBUG_TYPE,
            request: 'launch',
            name: typeof config.name === 'string' && config.name.trim() ? config.name : 'Python: Debug Current File',
            program: path.resolve(rawProgram),
            args,
            cwd: path.resolve(rawCwd),
            python: resolvedTarget.executable,
            justMyCode: config.justMyCode !== false,
            console: consoleMode,
            debugOptions
        };
        if (Object.keys(env).length > 0) {
            resolved.env = env;
        }
        return resolved;
    }

    async provideDebugAdapterExecutable(config: DebugConfiguration): Promise<DebugAdapterExecutable> {
        const resolved = await this.resolveTarget(config);
        return {
            command: resolved.executable,
            args: ['-Xfrozen_modules=off', '-m', 'debugpy.adapter']
        };
    }

    protected async resolveTarget(config: DebugConfiguration): Promise<ResolvedDebugTarget> {
        const targetId = typeof config.targetId === 'string' ? config.targetId.trim() : '';
        const targetRevision = typeof config.targetRevision === 'string' ? config.targetRevision.trim() : '';
        let resolution: PythonTargetResolution;
        try {
            if (targetId) {
                resolution = targetRevision
                    ? await this.targets.resolveExactTarget(targetId, targetRevision)
                    : await this.targets.resolveTarget(targetId);
            } else {
                const listed = await this.targets.listTargets({ searchWorkspace: true });
                const selectedId = typeof listed.selectedTargetId === 'string' ? listed.selectedTargetId : '';
                if (!selectedId) {
                    throw new Error('No Python environment is selected for debugging.');
                }
                resolution = await this.targets.resolveTarget(selectedId);
            }
        } catch (error) {
            if (error instanceof Error && /No Python environment/.test(error.message)) {
                throw error;
            }
            throw new Error('Could not resolve the selected Python target for debugging.');
        }
        const target = resolution.target;
        const launch = resolution.launch;
        if (
            resolution.error ||
            !target ||
            !launch ||
            launch.targetId !== target.id ||
            launch.revision !== target.revision ||
            (targetId && target.id !== targetId) ||
            (targetRevision && target.revision !== targetRevision) ||
            typeof launch.executable !== 'string' ||
            !launch.executable.trim()
        ) {
            throw new Error(
                resolution.error === 'staleTarget'
                    ? 'Selected Python environment changed. Refresh the environment and try debugging again.'
                    : 'Selected Python environment is unavailable for debugging.'
            );
        }
        return {
            target,
            executable: launch.executable,
            environment: launch.environment && typeof launch.environment === 'object' ? launch.environment : {}
        };
    }
}
