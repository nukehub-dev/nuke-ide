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
 * Python target identity and resolution.
 *
 * Produces opaque, stable target ids and filesystem-derived revisions for
 * concrete interpreter environments, and builds a bounded, credential-free
 * launch environment for spawning a verified interpreter.
 *
 * Kept free of Theia/inversify imports so vitest can exercise it directly.
 *
 * @module nuke-core/node
 * @see {@link PythonTargetService}
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import type { NukeEnvironment } from '../../common/nuke-core-protocol';
import type {
    PythonTargetKind,
    PythonTargetLaunchRecord,
    PythonTargetListResult,
    PythonTargetRef,
    PythonTargetResolution
} from '../../common/python-target-protocol';

const TARGET_KINDS: readonly PythonTargetKind[] = ['system', 'conda', 'venv', 'virtualenv', 'pyenv', 'poetry'];

const BLOCKED_ENV_EXACT = new Set(['SSH_AUTH_SOCK', 'SSH_AGENT_PID', 'SSH_ASKPASS', 'GIT_ASKPASS', 'GITHUB_TOKEN', 'GH_TOKEN']);

const BLOCKED_ENV_FRAGMENTS = [
    'TOKEN',
    'SECRET',
    'PASSWORD',
    'PASSWD',
    'API_KEY',
    'ACCESS_KEY',
    'AUTH',
    'COOKIE',
    'CREDENTIAL',
    'PRIVATE_KEY'
];

const ACTIVATION_ENV_KEYS = new Set(['VIRTUAL_ENV', 'CONDA_PREFIX', 'CONDA_DEFAULT_ENV', 'CONDA_PROMPT_MODIFIER', 'CONDA_SHLVL']);

const UNAVAILABLE_TARGET_MESSAGE = 'Python target is not available.';
const UNAVAILABLE_EXECUTABLE_MESSAGE = 'Python target executable is unavailable.';
const STALE_TARGET_MESSAGE = 'Python target changed since it was selected.';

function shortHash(value: unknown): string {
    return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24);
}

function normalizeTargetPath(input: string): string {
    if (!input) {
        return '';
    }
    let resolved = path.resolve(input);
    if (process.platform === 'win32') {
        resolved = resolved.replace(/\//g, '\\').toLowerCase();
        if (resolved.length > 3 && resolved.endsWith('\\')) {
            resolved = resolved.slice(0, -1);
        }
    }
    return resolved;
}

export function inferEnvironmentRoot(executablePath: string): string | undefined {
    if (!executablePath) {
        return undefined;
    }
    const parent = path.dirname(executablePath);
    const parentName = path.basename(parent).toLowerCase();
    if (parentName === 'bin' || parentName === 'scripts') {
        return path.dirname(parent);
    }
    return parent;
}

function normalizeTargetKind(kind: unknown): PythonTargetKind {
    return TARGET_KINDS.includes(kind as PythonTargetKind) ? (kind as PythonTargetKind) : 'system';
}

function boundedText(value: string, maxLength: number): string {
    const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
    return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength - 3)}...` : cleaned;
}

function fallbackDisplayName(env: NukeEnvironment, kind: PythonTargetKind): string {
    const envPath = env.envPath || inferEnvironmentRoot(env.pythonPath) || env.pythonPath;
    const base = envPath ? path.basename(envPath) : '';
    return base || kind;
}

function displayNameFor(env: NukeEnvironment, kind: PythonTargetKind): string {
    const raw = typeof env.name === 'string' ? env.name : '';
    return boundedText(raw, 200) || fallbackDisplayName(env, kind);
}

/**
 * Compute an opaque, stable target id from the environment kind, launch path
 * and environment prefix. Symlinks are deliberately not resolved so two venvs
 * sharing a base executable remain distinct targets.
 */
export function computePythonTargetId(kind: PythonTargetKind, launchPath: string, envPath?: string): string {
    const normalizedKind = normalizeTargetKind(kind);
    const normalizedLaunch = normalizeTargetPath(typeof launchPath === 'string' ? launchPath : '');
    const normalizedEnv = envPath ? normalizeTargetPath(envPath) : '';
    return shortHash(['python-target-id-v1', normalizedKind, normalizedLaunch, normalizedEnv]);
}

function statSignature(stat: fs.Stats): Record<string, unknown> {
    return {
        dev: stat.dev,
        ino: stat.ino,
        size: stat.size,
        mode: stat.mode,
        mtimeMs: stat.mtimeMs,
        ctimeMs: stat.ctimeMs
    };
}

async function metadataFingerprint(filePath: string): Promise<unknown> {
    try {
        const stat = await fs.promises.stat(filePath);
        if (!stat.isFile()) {
            return null;
        }
        let contentHash: string | null = null;
        try {
            const content = await fs.promises.readFile(filePath);
            contentHash = crypto.createHash('sha256').update(content).digest('hex');
        } catch {
            contentHash = null;
        }
        return { stat: statSignature(stat), contentHash };
    } catch {
        return null;
    }
}

/**
 * Inspect a target interpreter and compute its current revision. Never throws;
 * an absent or non-file executable yields `{ revision: 'missing', exists: false }`.
 */
export async function computePythonTargetRevision(launchPath: string, envPath?: string): Promise<{ revision: string; exists: boolean }> {
    if (!launchPath || typeof launchPath !== 'string') {
        return { revision: 'missing', exists: false };
    }
    try {
        const lstat = await fs.promises.lstat(launchPath);
        const stat = await fs.promises.stat(launchPath);
        if (!stat.isFile()) {
            return { revision: 'missing', exists: false };
        }
        let realPath: string | null = null;
        if (lstat.isSymbolicLink()) {
            try {
                realPath = await fs.promises.realpath(launchPath);
            } catch {
                return { revision: 'missing', exists: false };
            }
        }

        const metadataRoot = envPath ? path.resolve(envPath) : inferEnvironmentRoot(path.resolve(launchPath));
        const parts: unknown[] = [
            'python-target-revision-v1',
            normalizeTargetPath(launchPath),
            {
                isSymbolicLink: lstat.isSymbolicLink(),
                lstat: statSignature(lstat),
                stat: statSignature(stat),
                realPath: realPath ? normalizeTargetPath(realPath) : null
            }
        ];
        if (metadataRoot) {
            parts.push([
                await metadataFingerprint(path.join(metadataRoot, 'pyvenv.cfg')),
                await metadataFingerprint(path.join(metadataRoot, 'conda-meta', 'history'))
            ]);
        }
        return { revision: `rev-${shortHash(parts)}`, exists: true };
    } catch {
        return { revision: 'missing', exists: false };
    }
}

/**
 * Compute only the current target revision string. Never throws.
 */
export async function buildTargetRevision(executablePath: string, envPath?: string): Promise<string> {
    return (await computePythonTargetRevision(executablePath, envPath)).revision;
}

function isBlockedEnvKey(key: string): boolean {
    const upper = key.toUpperCase();
    if (upper.startsWith('THEIA_') || upper.startsWith('VSCODE_')) {
        return true;
    }
    if (BLOCKED_ENV_EXACT.has(upper)) {
        return true;
    }
    return BLOCKED_ENV_FRAGMENTS.some((fragment) => upper.includes(fragment));
}

/**
 * Build a filtered environment for spawning a target interpreter. Preserves
 * normal and scientific settings while stripping IDE internals and credentials,
 * activates the target environment, and prepends its binary directories to PATH.
 */
export function buildLaunchEnvironment(
    baseEnv: NodeJS.ProcessEnv,
    target: PythonTargetRef,
    envPath?: string,
    workspaceRoot?: string
): Record<string, string> {
    let effectiveEnvPath = envPath && envPath.length > 0 ? envPath : undefined;
    if (effectiveEnvPath && !path.isAbsolute(effectiveEnvPath) && workspaceRoot) {
        effectiveEnvPath = path.resolve(workspaceRoot, effectiveEnvPath);
    }
    if (effectiveEnvPath) {
        effectiveEnvPath = path.resolve(effectiveEnvPath);
    }

    const environment: Record<string, string> = {};
    const pathMatcher = process.platform === 'win32' ? /^path$/i : /^PATH$/;
    let pathKey = 'PATH';
    let existingPath: string | undefined;
    let foundPathKey = false;

    for (const [key, value] of Object.entries(baseEnv)) {
        if (typeof value !== 'string') {
            continue;
        }
        const upper = key.toUpperCase();
        if (isBlockedEnvKey(key) || ACTIVATION_ENV_KEYS.has(upper)) {
            continue;
        }
        if (pathMatcher.test(key)) {
            if (!foundPathKey) {
                pathKey = key;
                existingPath = value;
                foundPathKey = true;
            }
            continue;
        }
        environment[key] = value;
    }

    const prepend: string[] = [];
    if (effectiveEnvPath) {
        if (process.platform === 'win32') {
            prepend.push(path.join(effectiveEnvPath, 'Scripts'));
            if (target.kind === 'conda') {
                prepend.push(path.join(effectiveEnvPath, 'Library', 'bin'));
            }
            prepend.push(effectiveEnvPath);
        } else {
            prepend.push(path.join(effectiveEnvPath, 'bin'));
        }
    }

    const pathEntries: string[] = [];
    const seen = new Set<string>();
    const addPathEntry = (entry: string): void => {
        if (!entry) {
            return;
        }
        const comparable = process.platform === 'win32' ? entry.toLowerCase() : entry;
        if (seen.has(comparable)) {
            return;
        }
        seen.add(comparable);
        pathEntries.push(entry);
    };
    for (const entry of prepend) {
        addPathEntry(entry);
    }
    if (existingPath) {
        for (const entry of existingPath.split(path.delimiter)) {
            addPathEntry(entry);
        }
    }
    if (pathEntries.length > 0 || existingPath !== undefined) {
        environment[pathKey] = pathEntries.join(path.delimiter);
    }

    if (effectiveEnvPath) {
        if (target.kind === 'venv' || target.kind === 'virtualenv') {
            environment.VIRTUAL_ENV = effectiveEnvPath;
        } else if (target.kind === 'conda') {
            environment.CONDA_PREFIX = effectiveEnvPath;
        }
    }

    return environment;
}

function dedupeEnvironments(environments: NukeEnvironment[]): Array<{ env: NukeEnvironment; kind: PythonTargetKind; id: string }> {
    const seen = new Set<string>();
    const result: Array<{ env: NukeEnvironment; kind: PythonTargetKind; id: string }> = [];
    for (const env of environments) {
        if (!env || typeof env.pythonPath !== 'string' || env.pythonPath.length === 0) {
            continue;
        }
        const kind = normalizeTargetKind(env.type);
        const id = computePythonTargetId(kind, env.pythonPath, env.envPath);
        if (seen.has(id)) {
            continue;
        }
        seen.add(id);
        result.push({ env, kind, id });
    }
    return result;
}

function collisionNames(entries: Array<{ env: NukeEnvironment; kind: PythonTargetKind }>): Map<string, number> {
    const counts = new Map<string, number>();
    for (const { env, kind } of entries) {
        const name = displayNameFor(env, kind).toLowerCase();
        counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return counts;
}

function displayPathFor(env: NukeEnvironment, name: string, counts: Map<string, number>): string | undefined {
    if ((counts.get(name.toLowerCase()) ?? 0) <= 1) {
        return undefined;
    }
    const raw = env.envPath || env.pythonPath;
    const sanitized = boundedText(raw, 512);
    return sanitized.length > 0 ? sanitized : undefined;
}

/**
 * Resolve Python environments into opaque targets, verify exact revisions
 * against live filesystem state, and build backend-only launch records.
 */
export class PythonTargetResolver {
    async listTargets(environments: NukeEnvironment[], selected?: NukeEnvironment, warnings?: string[]): Promise<PythonTargetListResult> {
        const entries = dedupeEnvironments(Array.isArray(environments) ? environments : []);
        const counts = collisionNames(entries);
        const targets = await Promise.all(
            entries.map(async ({ env, kind, id }): Promise<PythonTargetRef> => {
                const name = displayNameFor(env, kind);
                const displayPath = displayPathFor(env, name, counts);
                const inspection = await computePythonTargetRevision(env.pythonPath, env.envPath);
                const target: PythonTargetRef = {
                    id,
                    kind,
                    displayName: name,
                    revision: inspection.revision
                };
                if (displayPath) {
                    target.displayPath = displayPath;
                }
                if (env.version) {
                    target.pythonVersion = env.version;
                }
                return target;
            })
        );

        let selectedTargetId: string | undefined;
        if (selected && typeof selected.pythonPath === 'string' && selected.pythonPath.length > 0) {
            const selectedKind = normalizeTargetKind(selected.type);
            const selectedId = computePythonTargetId(selectedKind, selected.pythonPath, selected.envPath);
            if (targets.some((target) => target.id === selectedId)) {
                selectedTargetId = selectedId;
            } else {
                const selectedLaunch = normalizeTargetPath(selected.pythonPath);
                const selectedEnv = selected.envPath ? normalizeTargetPath(selected.envPath) : '';
                const match = entries.find(({ env }) => {
                    if (normalizeTargetPath(env.pythonPath) !== selectedLaunch) {
                        return false;
                    }
                    if (!selectedEnv || !env.envPath) {
                        return true;
                    }
                    return normalizeTargetPath(env.envPath) === selectedEnv;
                });
                if (match && targets.some((target) => target.id === match.id)) {
                    selectedTargetId = match.id;
                }
            }
        }

        const result: PythonTargetListResult = { targets };
        if (selectedTargetId) {
            result.selectedTargetId = selectedTargetId;
        }
        const cleanWarnings = Array.isArray(warnings)
            ? warnings.filter((warning): warning is string => typeof warning === 'string' && warning.trim().length > 0)
            : [];
        if (cleanWarnings.length > 0) {
            result.warnings = cleanWarnings.map((warning) => boundedText(warning, 300));
        }
        return result;
    }

    async resolve(targetId: string, environments: NukeEnvironment[]): Promise<PythonTargetResolution> {
        return this.resolveInternal(targetId, undefined, environments);
    }

    async resolveExact(targetId: string, expectedRevision: string, environments: NukeEnvironment[]): Promise<PythonTargetResolution> {
        return this.resolveInternal(targetId, expectedRevision, environments);
    }

    private async resolveInternal(
        targetId: string,
        expectedRevision: string | undefined,
        environments: NukeEnvironment[]
    ): Promise<PythonTargetResolution> {
        if (!targetId || typeof targetId !== 'string') {
            return { error: 'unavailableTarget', message: UNAVAILABLE_TARGET_MESSAGE };
        }
        const entries = dedupeEnvironments(Array.isArray(environments) ? environments : []);
        const match = entries.find(({ id }) => id === targetId);
        if (!match) {
            return { error: 'unavailableTarget', message: UNAVAILABLE_TARGET_MESSAGE };
        }

        const { env, kind, id } = match;
        const counts = collisionNames(entries);
        const name = displayNameFor(env, kind);
        const displayPath = displayPathFor(env, name, counts);
        const inspection = await computePythonTargetRevision(env.pythonPath, env.envPath);
        const target: PythonTargetRef = {
            id,
            kind,
            displayName: name,
            revision: inspection.revision
        };
        if (displayPath) {
            target.displayPath = displayPath;
        }
        if (env.version) {
            target.pythonVersion = env.version;
        }

        if (!inspection.exists) {
            return { target, error: 'unavailableTarget', message: UNAVAILABLE_EXECUTABLE_MESSAGE };
        }
        if (expectedRevision !== undefined && expectedRevision !== inspection.revision) {
            return { target, error: 'staleTarget', message: STALE_TARGET_MESSAGE };
        }

        const launch: PythonTargetLaunchRecord = {
            targetId: target.id,
            revision: target.revision,
            executable: env.pythonPath,
            kind: target.kind,
            cwdPolicy: 'document',
            environment: buildLaunchEnvironment(process.env, target, env.envPath)
        };
        if (env.envPath) {
            launch.envPath = env.envPath;
            launch.prefix = env.envPath;
        }
        return { target, launch };
    }
}
