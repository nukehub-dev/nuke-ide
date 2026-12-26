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
 * Target-aware Ruff formatting and linting service.
 *
 * Resolves the exact Core Python target before invoking Ruff, feeds the
 * unsaved source over stdin with `--stdin-filename`, never edits files, and
 * returns structured results where failures leave the editor buffer untouched.
 *
 * @module nuke-python/node
 */

import { ChildProcess, SpawnOptions } from 'child_process';
import * as path from 'path';
import {
    PYTHON_TOOL_LIMITS,
    PythonFormatRequest,
    PythonFormatResult,
    PythonLintDiagnostic,
    PythonLintRequest,
    PythonLintResult
} from '../common/nuke-python-protocol';
import {
    BoundedBuffer,
    boundedErrorText,
    boundMessage,
    defaultSpawn,
    realpathDirectory,
    signalProcessTree,
    SpawnFunction
} from './python-process-utils';
import { PythonTargetLookup, resolveLaunchOrError } from './python-target-lookup';

export interface PythonRuffServiceOptions {
    lookup: PythonTargetLookup;
    ruffBinary?: string;
    spawn?: SpawnFunction;
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_DIAGNOSTICS = 1000;
const MAX_DIAGNOSTIC_MESSAGE = 1000;

interface SpawnAttemptError {
    kind: 'spawnError';
    code?: string;
}

interface SpawnAttemptSuccess {
    kind: 'spawned';
    exitCode?: number;
    signal?: string;
    stdout: string;
    stderr: string;
    error?: string;
}

type SpawnAttemptResult = SpawnAttemptError | SpawnAttemptSuccess;

interface RuffInvocation {
    command: string;
    prefixArgs: string[];
    env: NodeJS.ProcessEnv;
}

function positiveInt(value: unknown, fallback: number): number {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 1) {
        return Math.floor(value);
    }
    return fallback;
}

function mapSeverity(code: string | undefined, raw: unknown): PythonLintDiagnostic['severity'] {
    if (typeof raw === 'string') {
        const normalized = raw.trim().toLowerCase();
        if (normalized === 'error' || normalized === 'warning' || normalized === 'info') {
            return normalized;
        }
    } else if (typeof raw === 'number') {
        if (raw === 1) {
            return 'error';
        }
        if (raw === 2) {
            return 'warning';
        }
        if (raw >= 3) {
            return 'info';
        }
    }
    const upper = (code ?? '').trim().toUpperCase();
    if (upper.startsWith('E') || upper.startsWith('F')) {
        return 'error';
    }
    if (upper.startsWith('W')) {
        return 'warning';
    }
    return 'info';
}

/**
 * Normalize Ruff `check --output-format=json` entries into bounded protocol
 * diagnostics with 1-based line/column ranges.
 */
export function normalizeRuffDiagnostics(raw: unknown): PythonLintDiagnostic[] | undefined {
    if (!Array.isArray(raw)) {
        return undefined;
    }
    const diagnostics: PythonLintDiagnostic[] = [];
    for (const entry of raw) {
        if (diagnostics.length >= MAX_DIAGNOSTICS) {
            break;
        }
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            continue;
        }
        const item = entry as Record<string, unknown>;
        const location = item.location && typeof item.location === 'object' ? (item.location as Record<string, unknown>) : {};
        const endLocation =
            item.end_location && typeof item.end_location === 'object' ? (item.end_location as Record<string, unknown>) : {};
        const line = positiveInt(location.row, 1);
        const column = positiveInt(location.column, 1);
        let endLine = positiveInt(endLocation.row, line);
        let endColumn = positiveInt(endLocation.column, column);
        if (endLine < line) {
            endLine = line;
            endColumn = column;
        } else if (endLine === line && endColumn < column) {
            endColumn = column;
        }
        const code = typeof item.code === 'string' && item.code.length > 0 ? item.code : undefined;
        const message =
            typeof item.message === 'string' && item.message.trim().length > 0
                ? boundMessage(item.message, MAX_DIAGNOSTIC_MESSAGE, 'Ruff diagnostic')
                : 'Ruff diagnostic';
        const diagnostic: PythonLintDiagnostic = {
            line,
            column,
            endLine,
            endColumn,
            severity: mapSeverity(code, item.severity),
            message
        };
        if (code) {
            diagnostic.code = code;
        }
        diagnostics.push(diagnostic);
    }
    return diagnostics;
}

export class PythonRuffService {
    private readonly lookup: PythonTargetLookup;
    private readonly spawn: SpawnFunction;
    private readonly env: NodeJS.ProcessEnv;
    private readonly platform: NodeJS.Platform;
    private readonly ruffBinary?: string;
    private readonly timeoutMs: number;

    constructor(options: PythonRuffServiceOptions);
    constructor(lookup: PythonTargetLookup, options?: Omit<PythonRuffServiceOptions, 'lookup'>);
    constructor(optionsOrLookup: PythonRuffServiceOptions | PythonTargetLookup, maybeOptions?: Omit<PythonRuffServiceOptions, 'lookup'>) {
        const options: PythonRuffServiceOptions =
            'lookup' in optionsOrLookup ? optionsOrLookup : { ...(maybeOptions ?? {}), lookup: optionsOrLookup };
        this.lookup = options.lookup;
        this.spawn = options.spawn ?? defaultSpawn;
        this.env = options.env ?? process.env;
        this.platform = options.platform ?? process.platform;
        const binary = (options.ruffBinary ?? '').trim();
        this.ruffBinary = binary.length > 0 ? binary : undefined;
        this.timeoutMs = Math.max(1, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    }

    async format(request: PythonFormatRequest): Promise<PythonFormatResult> {
        const failure = (error: string): PythonFormatResult => ({ ok: false, changed: false, error });
        if (!request || typeof request !== 'object') {
            return failure('Python format request is invalid.');
        }
        const resolved = await resolveLaunchOrError(this.lookup, request.targetId, request.targetRevision);
        if (!resolved.ok) {
            return failure(resolved.error.message);
        }
        if (typeof request.source !== 'string') {
            return failure('Python source must be a string.');
        }
        const sourceBytes = Buffer.byteLength(request.source, 'utf8');
        if (sourceBytes > PYTHON_TOOL_LIMITS.maxSourceBytes) {
            return failure(`Python source exceeds the maximum size of ${PYTHON_TOOL_LIMITS.maxSourceBytes} bytes.`);
        }
        const prepared = await this.prepareRequest(request);
        if (!prepared.ok) {
            return failure(prepared.error);
        }
        const result = await this.invoke(resolved.launch.executable, resolved.launch.environment, prepared.cwd, request.source, [
            'format',
            '--stdin-filename',
            prepared.stdinFilename,
            '-'
        ]);
        if (result.kind === 'error') {
            return failure(result.error);
        }
        if (result.exitCode !== 0) {
            const detail =
                boundedErrorText(result.stderr) ||
                boundedErrorText(result.stdout) ||
                `Ruff format failed with exit code ${String(result.exitCode ?? 'unknown')}.`;
            return failure(detail);
        }
        const formatted = result.stdout;
        return { ok: true, changed: formatted !== request.source, source: formatted };
    }

    async lint(request: PythonLintRequest): Promise<PythonLintResult> {
        const failure = (error: string): PythonLintResult => ({ ok: false, diagnostics: [], error });
        if (!request || typeof request !== 'object') {
            return failure('Python lint request is invalid.');
        }
        const resolved = await resolveLaunchOrError(this.lookup, request.targetId, request.targetRevision);
        if (!resolved.ok) {
            return failure(resolved.error.message);
        }
        if (typeof request.source !== 'string') {
            return failure('Python source must be a string.');
        }
        if (Buffer.byteLength(request.source, 'utf8') > PYTHON_TOOL_LIMITS.maxSourceBytes) {
            return failure(`Python source exceeds the maximum size of ${PYTHON_TOOL_LIMITS.maxSourceBytes} bytes.`);
        }
        const prepared = await this.prepareRequest(request);
        if (!prepared.ok) {
            return failure(prepared.error);
        }
        const result = await this.invoke(resolved.launch.executable, resolved.launch.environment, prepared.cwd, request.source, [
            'check',
            '--output-format=json',
            '--stdin-filename',
            prepared.stdinFilename,
            '-'
        ]);
        if (result.kind === 'error') {
            return failure(result.error);
        }
        if (result.exitCode !== 0 && result.exitCode !== 1) {
            const detail =
                boundedErrorText(result.stderr) ||
                boundedErrorText(result.stdout) ||
                `Ruff check failed with exit code ${String(result.exitCode ?? 'unknown')}.`;
            return failure(detail);
        }
        const output = result.stdout.trim();
        if (output.length === 0) {
            if (result.exitCode === 0) {
                return { ok: true, diagnostics: [] };
            }
            const detail = boundedErrorText(result.stderr) || 'Ruff check produced no diagnostics.';
            return { ok: false, diagnostics: [], error: detail };
        }
        let parsed: unknown;
        try {
            parsed = JSON.parse(output);
        } catch {
            return { ok: false, diagnostics: [], error: 'Ruff produced invalid JSON diagnostics.' };
        }
        const diagnostics = normalizeRuffDiagnostics(parsed);
        if (!diagnostics) {
            return { ok: false, diagnostics: [], error: 'Ruff produced invalid diagnostics output.' };
        }
        return { ok: true, diagnostics };
    }

    private async prepareRequest(request: {
        filePath?: unknown;
        cwd?: unknown;
    }): Promise<{ ok: true; cwd: string; stdinFilename: string } | { ok: false; error: string }> {
        let filePath: string | undefined;
        if (request.filePath !== undefined) {
            if (typeof request.filePath !== 'string') {
                return { ok: false, error: 'Python file path must be a string.' };
            }
            if (request.filePath.includes('\u0000')) {
                return { ok: false, error: 'Python file path is invalid.' };
            }
            filePath = request.filePath.length > 0 ? request.filePath : undefined;
        }
        let cwd: string | undefined;
        if (request.cwd !== undefined) {
            if (typeof request.cwd !== 'string' || request.cwd.length === 0 || !path.isAbsolute(request.cwd)) {
                return { ok: false, error: 'Working directory must be an absolute path.' };
            }
            const real = await realpathDirectory(request.cwd);
            if (!real) {
                return { ok: false, error: 'Working directory is unavailable.' };
            }
            cwd = real;
        }
        if (!cwd && filePath && path.isAbsolute(filePath)) {
            cwd = await realpathDirectory(path.dirname(filePath));
        }
        if (!cwd) {
            cwd = await realpathDirectory(process.cwd());
        }
        if (!cwd) {
            return { ok: false, error: 'Working directory is unavailable.' };
        }
        return { ok: true, cwd, stdinFilename: filePath ?? 'stdin.py' };
    }

    private invocations(targetExecutable: string, targetEnvironment: Record<string, string>): RuffInvocation[] {
        const explicit = this.ruffBinary ?? ((this.env.NUKE_RUFF_PATH ?? '').trim() || undefined);
        if (explicit) {
            return [{ command: explicit, prefixArgs: [], env: { ...this.env } }];
        }
        return [
            { command: 'ruff', prefixArgs: [], env: { ...this.env } },
            { command: targetExecutable, prefixArgs: ['-m', 'ruff'], env: { ...targetEnvironment } }
        ];
    }

    private async invoke(
        targetExecutable: string,
        targetEnvironment: Record<string, string>,
        cwd: string,
        source: string,
        toolArgs: string[]
    ): Promise<{ kind: 'error'; error: string } | { kind: 'ok'; exitCode?: number; stdout: string; stderr: string }> {
        const invocations = this.invocations(targetExecutable, targetEnvironment);
        let lastError = 'Ruff is unavailable in this environment.';
        for (let index = 0; index < invocations.length; index += 1) {
            const invocation = invocations[index];
            const args = [...invocation.prefixArgs, ...toolArgs];
            const attempt = await this.runAttempt(invocation, args, cwd, source);
            if (attempt.kind === 'spawnError') {
                lastError =
                    attempt.code === 'ENOENT' && invocations.length > 1
                        ? 'Ruff is unavailable in this environment.'
                        : 'Ruff could not be started.';
                if (attempt.code === 'ENOENT' && invocations.length > 1 && index < invocations.length - 1) {
                    continue;
                }
                return { kind: 'error', error: lastError };
            }
            if (attempt.error) {
                return { kind: 'error', error: attempt.error };
            }
            return { kind: 'ok', exitCode: attempt.exitCode, stdout: attempt.stdout, stderr: attempt.stderr };
        }
        return { kind: 'error', error: lastError };
    }

    private runAttempt(invocation: RuffInvocation, args: string[], cwd: string, source: string): Promise<SpawnAttemptResult> {
        return new Promise<SpawnAttemptResult>((resolve) => {
            let settled = false;
            let child: ChildProcess;
            let timer: NodeJS.Timeout | undefined;
            const finish = (result: SpawnAttemptResult): void => {
                if (settled) {
                    return;
                }
                settled = true;
                if (timer) {
                    clearTimeout(timer);
                }
                resolve(result);
            };
            const spawnOptions: SpawnOptions = {
                cwd,
                env: invocation.env,
                shell: false,
                detached: this.platform !== 'win32',
                stdio: ['pipe', 'pipe', 'pipe'],
                windowsHide: true
            };
            try {
                child = this.spawn(invocation.command, args, spawnOptions);
            } catch {
                resolve({ kind: 'spawnError' });
                return;
            }
            const stdout = new BoundedBuffer();
            const stderr = new BoundedBuffer();
            let spawnErrorCode: string | undefined;
            let sawSpawnError = false;
            let overflowed = false;

            timer = setTimeout(() => {
                signalProcessTree(child, 'SIGKILL', this.platform);
                finish({ kind: 'spawned', stdout: stdout.toString(), stderr: stderr.toString(), error: 'Ruff timed out.' });
            }, this.timeoutMs);

            const checkOverflow = (): void => {
                if (overflowed || settled) {
                    return;
                }
                if (stdout.wasTruncated || stderr.wasTruncated) {
                    overflowed = true;
                    signalProcessTree(child, 'SIGKILL', this.platform);
                    finish({
                        kind: 'spawned',
                        stdout: '',
                        stderr: '',
                        error: `Ruff output exceeded the maximum size of ${PYTHON_TOOL_LIMITS.maxOutputBytes} bytes.`
                    });
                }
            };
            child.stdout?.on('data', (chunk: Buffer | string) => {
                stdout.append(chunk);
                checkOverflow();
            });
            child.stderr?.on('data', (chunk: Buffer | string) => {
                stderr.append(chunk);
                checkOverflow();
            });
            child.once('error', (error: Error) => {
                sawSpawnError = true;
                spawnErrorCode = (error as NodeJS.ErrnoException).code;
                finish({ kind: 'spawnError', code: spawnErrorCode });
            });
            child.once('close', (code: number | null, signal: NodeJS.Signals | null) => {
                if (sawSpawnError) {
                    return;
                }
                finish({
                    kind: 'spawned',
                    exitCode: typeof code === 'number' ? code : undefined,
                    signal: signal ?? undefined,
                    stdout: stdout.toString(),
                    stderr: stderr.toString()
                });
            });
            if (child.stdin) {
                child.stdin.on('error', () => {
                    // Ruff may close stdin early (for example on a syntax error).
                });
                try {
                    child.stdin.end(source, 'utf8');
                } catch {
                    // Ignore write errors; the close/error handlers report the outcome.
                }
            }
        });
    }
}
