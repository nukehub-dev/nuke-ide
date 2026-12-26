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
 * Target-aware Python editor intelligence service.
 *
 * Runs `completion_helper.py` with the exact selected Core target in isolated
 * mode for completion, hover and definition requests. Source is parsed only
 * (never executed); spawn is shell-free, one-shot, timeout-bounded and
 * output-bounded.
 *
 * @module nuke-python/node
 */

import { ChildProcess, SpawnOptions } from 'child_process';
import * as path from 'path';
import { resolvePythonScript } from 'nuke-core/lib/node/utils/script-resolver';
import {
    PYTHON_INTELLIGENCE_LIMITS,
    PythonCompletionItem,
    PythonCompletionResult,
    PythonDefinitionLocation,
    PythonDefinitionResult,
    PythonHoverResult,
    PythonIntelligenceRequest,
    PythonSignature,
    PythonSignatureHelpResult,
    PythonSignatureParameter
} from '../common/nuke-python-intelligence';
import { defaultSpawn, realpathDirectory, signalProcessTree, SpawnFunction } from './python-process-utils';
import { PythonTargetLookup, resolveLaunchOrError } from './python-target-lookup';

export interface PythonIntelligenceServiceOptions {
    lookup: PythonTargetLookup;
    spawn?: SpawnFunction;
    platform?: NodeJS.Platform;
    pythonDir?: string;
    helperPath?: string;
    timeoutMs?: number;
}

interface JsonResponse {
    ok?: unknown;
    error?: unknown;
    engine?: unknown;
    items?: unknown;
    contents?: unknown;
    locations?: unknown;
    signatures?: unknown;
    activeSignature?: unknown;
    activeParameter?: unknown;
}

function boundedText(value: unknown, maxLength: number): string | undefined {
    if (typeof value !== 'string' || value.length === 0) {
        return undefined;
    }
    const cleaned = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
    return cleaned.length > maxLength ? `${cleaned.slice(0, Math.max(0, maxLength - 3))}...` : cleaned;
}

function validPosition(value: unknown): number | undefined {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 1_000_000) {
        return undefined;
    }
    return value;
}

function normalizeCompletions(raw: unknown): PythonCompletionItem[] {
    if (!Array.isArray(raw)) {
        return [];
    }
    const items: PythonCompletionItem[] = [];
    for (const entry of raw) {
        if (items.length >= PYTHON_INTELLIGENCE_LIMITS.maxCompletions) {
            break;
        }
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            continue;
        }
        const record = entry as Record<string, unknown>;
        const label = boundedText(record.label, 256);
        if (!label) {
            continue;
        }
        const item: PythonCompletionItem = { label };
        const kind = boundedText(record.kind, 64);
        if (kind) {
            item.kind = kind;
        }
        const detail = boundedText(record.detail, 512);
        if (detail) {
            item.detail = detail;
        }
        const documentation = boundedText(record.documentation, 2048);
        if (documentation) {
            item.documentation = documentation;
        }
        const insertText = boundedText(record.insertText, 256);
        if (insertText) {
            item.insertText = insertText;
        }
        items.push(item);
    }
    return items;
}

function normalizeHover(raw: unknown): string[] {
    if (!Array.isArray(raw)) {
        return [];
    }
    const contents: string[] = [];
    let total = 0;
    for (const entry of raw) {
        if (contents.length >= 8 || total >= PYTHON_INTELLIGENCE_LIMITS.maxHoverChars) {
            break;
        }
        const text = boundedText(entry, PYTHON_INTELLIGENCE_LIMITS.maxHoverChars - total);
        if (!text) {
            continue;
        }
        contents.push(text);
        total += text.length;
    }
    return contents;
}

function normalizeDefinitions(raw: unknown): PythonDefinitionLocation[] {
    if (!Array.isArray(raw)) {
        return [];
    }
    const locations: PythonDefinitionLocation[] = [];
    for (const entry of raw) {
        if (locations.length >= PYTHON_INTELLIGENCE_LIMITS.maxDefinitions) {
            break;
        }
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            continue;
        }
        const record = entry as Record<string, unknown>;
        const filePath = typeof record.filePath === 'string' && path.isAbsolute(record.filePath) ? record.filePath : '';
        const line = validPosition(record.line);
        const column = validPosition(record.column);
        if (!filePath || !line || !column) {
            continue;
        }
        const location: PythonDefinitionLocation = { filePath, line, column };
        const name = boundedText(record.name, 256);
        if (name) {
            location.name = name;
        }
        locations.push(location);
    }
    return locations;
}

function normalizeSignatures(raw: unknown): PythonSignature[] {
    if (!Array.isArray(raw)) {
        return [];
    }
    const signatures: PythonSignature[] = [];
    for (const entry of raw) {
        if (signatures.length >= PYTHON_INTELLIGENCE_LIMITS.maxSignatures) {
            break;
        }
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            continue;
        }
        const record = entry as Record<string, unknown>;
        const label = boundedText(record.label, 512);
        if (!label) {
            continue;
        }
        const parameters: PythonSignatureParameter[] = [];
        if (Array.isArray(record.parameters)) {
            for (const param of record.parameters) {
                if (parameters.length >= PYTHON_INTELLIGENCE_LIMITS.maxSignatureParameters) {
                    break;
                }
                if (!param || typeof param !== 'object' || Array.isArray(param)) {
                    continue;
                }
                const paramRecord = param as Record<string, unknown>;
                const paramLabel = boundedText(paramRecord.label, 256);
                if (!paramLabel) {
                    continue;
                }
                const documentation = boundedText(paramRecord.documentation, 1024);
                parameters.push(documentation ? { label: paramLabel, documentation } : { label: paramLabel });
            }
        }
        const signature: PythonSignature = { label, parameters };
        const documentation = boundedText(record.documentation, 2048);
        if (documentation) {
            signature.documentation = documentation;
        }
        if (
            typeof record.activeParameter === 'number' &&
            Number.isInteger(record.activeParameter) &&
            record.activeParameter >= 0 &&
            record.activeParameter < parameters.length
        ) {
            signature.activeParameter = record.activeParameter;
        }
        signatures.push(signature);
    }
    return signatures;
}

function normalizedIndex(value: unknown, length: number): number | undefined {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value >= length) {
        return undefined;
    }
    return value;
}

export class PythonIntelligenceService {
    private readonly lookup: PythonTargetLookup;
    private readonly spawn: SpawnFunction;
    private readonly platform: NodeJS.Platform;
    private readonly helperPath: string;
    private readonly timeoutMs: number;

    constructor(options: PythonIntelligenceServiceOptions);
    constructor(lookup: PythonTargetLookup, options?: Omit<PythonIntelligenceServiceOptions, 'lookup'>);
    constructor(
        optionsOrLookup: PythonIntelligenceServiceOptions | PythonTargetLookup,
        maybeOptions?: Omit<PythonIntelligenceServiceOptions, 'lookup'>
    ) {
        const options: PythonIntelligenceServiceOptions =
            'lookup' in optionsOrLookup ? optionsOrLookup : { ...(maybeOptions ?? {}), lookup: optionsOrLookup };
        this.lookup = options.lookup;
        this.spawn = options.spawn ?? defaultSpawn;
        this.platform = options.platform ?? process.platform;
        const resolvedPythonDir = resolvePythonScript({ packageName: 'nuke-python', scriptName: 'completion_helper.py' });
        const pythonDir =
            options.pythonDir ?? (resolvedPythonDir ? path.dirname(resolvedPythonDir) : path.resolve(__dirname, '../../python'));
        this.helperPath = options.helperPath ?? path.join(pythonDir, 'completion_helper.py');
        this.timeoutMs = Math.max(1, options.timeoutMs ?? PYTHON_INTELLIGENCE_LIMITS.timeoutMs);
    }

    async complete(request: PythonIntelligenceRequest): Promise<PythonCompletionResult> {
        const failure = (error: string): PythonCompletionResult => ({ ok: false, items: [], error });
        const prepared = await this.prepare(request);
        if (!prepared.ok) {
            return failure(prepared.error);
        }
        const response = await this.invoke('complete', prepared.request);
        if (!response.ok) {
            return failure(response.error);
        }
        const result: PythonCompletionResult = { ok: true, items: normalizeCompletions(response.raw.items) };
        const engine = boundedText(response.raw.engine, 64);
        if (engine) {
            result.engine = engine;
        }
        return result;
    }

    async hover(request: PythonIntelligenceRequest): Promise<PythonHoverResult> {
        const failure = (error: string): PythonHoverResult => ({ ok: false, contents: [], error });
        const prepared = await this.prepare(request);
        if (!prepared.ok) {
            return failure(prepared.error);
        }
        const response = await this.invoke('hover', prepared.request);
        if (!response.ok) {
            return failure(response.error);
        }
        const result: PythonHoverResult = { ok: true, contents: normalizeHover(response.raw.contents) };
        const engine = boundedText(response.raw.engine, 64);
        if (engine) {
            result.engine = engine;
        }
        return result;
    }

    async definition(request: PythonIntelligenceRequest): Promise<PythonDefinitionResult> {
        const failure = (error: string): PythonDefinitionResult => ({ ok: false, locations: [], error });
        const prepared = await this.prepare(request);
        if (!prepared.ok) {
            return failure(prepared.error);
        }
        const response = await this.invoke('definition', prepared.request);
        if (!response.ok) {
            return failure(response.error);
        }
        const result: PythonDefinitionResult = { ok: true, locations: normalizeDefinitions(response.raw.locations) };
        const engine = boundedText(response.raw.engine, 64);
        if (engine) {
            result.engine = engine;
        }
        return result;
    }

    async signature(request: PythonIntelligenceRequest): Promise<PythonSignatureHelpResult> {
        const failure = (error: string): PythonSignatureHelpResult => ({ ok: false, signatures: [], error });
        const prepared = await this.prepare(request);
        if (!prepared.ok) {
            return failure(prepared.error);
        }
        const response = await this.invoke('signature', prepared.request);
        if (!response.ok) {
            return failure(response.error);
        }
        const signatures = normalizeSignatures(response.raw.signatures);
        const result: PythonSignatureHelpResult = { ok: true, signatures };
        const activeSignature = normalizedIndex(response.raw.activeSignature, signatures.length);
        if (activeSignature !== undefined) {
            result.activeSignature = activeSignature;
        }
        const activeSignatureRecord = activeSignature !== undefined ? signatures[activeSignature] : undefined;
        const activeParameter =
            normalizedIndex(response.raw.activeParameter, activeSignatureRecord?.parameters.length ?? 0) ??
            activeSignatureRecord?.activeParameter;
        if (activeParameter !== undefined) {
            result.activeParameter = activeParameter;
        }
        const engine = boundedText(response.raw.engine, 64);
        if (engine) {
            result.engine = engine;
        }
        return result;
    }

    private async prepare(request: PythonIntelligenceRequest): Promise<
        | {
              ok: true;
              request: {
                  targetId: string;
                  targetRevision: string;
                  source: string;
                  line: number;
                  column: number;
                  cwd: string;
                  filePath?: string;
              };
          }
        | { ok: false; error: string }
    > {
        if (!request || typeof request !== 'object') {
            return { ok: false, error: 'Python intelligence request is invalid.' };
        }
        if (typeof request.source !== 'string') {
            return { ok: false, error: 'Python source must be a string.' };
        }
        if (Buffer.byteLength(request.source, 'utf8') > PYTHON_INTELLIGENCE_LIMITS.maxSourceBytes) {
            return { ok: false, error: 'Python source exceeds the maximum size.' };
        }
        const line = validPosition(request.line);
        const column = validPosition(request.column);
        if (!line || !column) {
            return { ok: false, error: 'Python editor position is invalid.' };
        }
        if (request.filePath !== undefined && (typeof request.filePath !== 'string' || request.filePath.includes('\u0000'))) {
            return { ok: false, error: 'Python file path is invalid.' };
        }
        let cwd: string | undefined;
        if (request.cwd !== undefined) {
            if (typeof request.cwd !== 'string' || !path.isAbsolute(request.cwd)) {
                return { ok: false, error: 'Working directory must be an absolute path.' };
            }
            cwd = await realpathDirectory(request.cwd);
            if (!cwd) {
                return { ok: false, error: 'Working directory is unavailable.' };
            }
        }
        if (!cwd && request.filePath) {
            cwd = await realpathDirectory(path.dirname(request.filePath));
        }
        if (!cwd) {
            cwd = await realpathDirectory(process.cwd());
        }
        if (!cwd) {
            return { ok: false, error: 'Working directory is unavailable.' };
        }
        return {
            ok: true,
            request: {
                targetId: typeof request.targetId === 'string' ? request.targetId : '',
                targetRevision: typeof request.targetRevision === 'string' ? request.targetRevision : '',
                source: request.source,
                line,
                column,
                cwd,
                ...(request.filePath ? { filePath: request.filePath } : {})
            }
        };
    }

    private async invoke(
        kind: 'complete' | 'hover' | 'definition' | 'signature',
        prepared: {
            targetId: string;
            targetRevision: string;
            source: string;
            line: number;
            column: number;
            cwd: string;
            filePath?: string;
        }
    ): Promise<{ ok: true; raw: JsonResponse } | { ok: false; error: string }> {
        const resolved = await resolveLaunchOrError(this.lookup, prepared.targetId, prepared.targetRevision);
        if (!resolved.ok) {
            return { ok: false, error: resolved.error.message };
        }
        const payload = JSON.stringify({
            version: 1,
            kind,
            source: prepared.source,
            line: prepared.line,
            column: prepared.column,
            ...(prepared.filePath ? { filePath: prepared.filePath } : {}),
            cwd: prepared.cwd
        });
        const spawnOptions: SpawnOptions = {
            cwd: prepared.cwd,
            env: resolved.launch.environment,
            shell: false,
            detached: this.platform !== 'win32',
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true
        };
        let child: ChildProcess;
        try {
            child = this.spawn(resolved.launch.executable, ['-I', '-u', this.helperPath], spawnOptions);
        } catch {
            return { ok: false, error: 'Python intelligence helper could not be started.' };
        }
        const maxBytes = PYTHON_INTELLIGENCE_LIMITS.maxOutputBytes;
        let stdout = '';
        let stderr = '';
        let oversized = false;
        let timedOut = false;
        child.stdout?.on('data', (chunk: Buffer | string) => {
            if (stdout.length >= maxBytes) {
                oversized = true;
                return;
            }
            stdout += chunk.toString();
            if (stdout.length > maxBytes) {
                stdout = stdout.slice(0, maxBytes);
                oversized = true;
            }
        });
        child.stderr?.on('data', (chunk: Buffer | string) => {
            if (stderr.length < 4096) {
                stderr += chunk.toString();
            }
        });
        let timer: NodeJS.Timeout | undefined;
        try {
            const result = await new Promise<{ exitCode?: number | null; signal?: string | null; spawnError?: boolean }>((resolve) => {
                let settled = false;
                const finish = (value: { exitCode?: number | null; signal?: string | null; spawnError?: boolean }): void => {
                    if (settled) {
                        return;
                    }
                    settled = true;
                    if (timer) {
                        clearTimeout(timer);
                        timer = undefined;
                    }
                    resolve(value);
                };
                timer = setTimeout(() => {
                    timedOut = true;
                    signalProcessTree(child, 'SIGTERM', this.platform);
                    setTimeout(() => signalProcessTree(child, 'SIGKILL', this.platform), 500);
                }, this.timeoutMs);
                child.once('error', () => finish({ spawnError: true }));
                child.once('close', (code, signal) => finish({ exitCode: code, signal }));
                try {
                    child.stdin?.end(payload + '\n');
                } catch {
                    // Child exited before accepting input.
                }
            });
            if (result.spawnError) {
                return { ok: false, error: 'Python intelligence helper could not be started.' };
            }
            if (timedOut) {
                return { ok: false, error: 'Python intelligence request timed out.' };
            }
            if (oversized) {
                return { ok: false, error: 'Python intelligence output exceeded the maximum size.' };
            }
            if (result.exitCode !== 0) {
                return { ok: false, error: 'Python intelligence helper failed.' };
            }
            const line = stdout.trim().split(/\r?\n/).filter(Boolean).pop() ?? '';
            let parsed: unknown;
            try {
                parsed = JSON.parse(line);
            } catch {
                return { ok: false, error: 'Python intelligence helper returned invalid output.' };
            }
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                return { ok: false, error: 'Python intelligence helper returned invalid output.' };
            }
            const raw = parsed as JsonResponse;
            if (raw.ok !== true) {
                return { ok: false, error: boundedText(raw.error, 240) ?? 'Python intelligence request failed.' };
            }
            return { ok: true, raw };
        } finally {
            if (timer) {
                clearTimeout(timer);
            }
            if (child.exitCode === null && child.signalCode === null) {
                signalProcessTree(child, 'SIGKILL', this.platform);
            }
        }
    }
}
