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
 * Pure notebook runtime readiness types and guards shared by the controller,
 * Workbench and Classic outline surfaces.
 *
 * @module nuke-notebook/browser/kernel
 */

export type NotebookKernelReadinessState = 'unknown' | 'pending' | 'enabled' | 'disabled' | 'helper-unavailable' | 'error';

/**
 * Classify a backend readiness response. Both `ready` and `nativeExecution`
 * must be booleans; optional `message`/`profile` fields are validated when
 * present. Malformed or contradictory payloads fail closed as `error` rather
 * than being mistaken for a profile-disabled runtime.
 */
export function classifyReadinessResponse(response: unknown): NotebookKernelReadinessState {
    if (!response || typeof response !== 'object' || Array.isArray(response)) {
        return 'error';
    }
    const info = response as Record<string, unknown>;
    const { ready, nativeExecution, message, profile } = info;
    if (typeof ready !== 'boolean' || typeof nativeExecution !== 'boolean') {
        return 'error';
    }
    if (message !== undefined && typeof message !== 'string') {
        return 'error';
    }
    if (profile !== undefined && typeof profile !== 'string') {
        return 'error';
    }
    if (!nativeExecution) {
        return ready ? 'error' : 'disabled';
    }
    return ready ? 'enabled' : 'helper-unavailable';
}

export interface NativeExecutionGateLike {
    isNativeExecutionEnabled?(): boolean;
}

/** Read native execution availability without trusting a broken gate. */
export function isNativeExecutionAvailable(gate: NativeExecutionGateLike | undefined): boolean {
    if (!gate || typeof gate.isNativeExecutionEnabled !== 'function') {
        return true;
    }
    try {
        return gate.isNativeExecutionEnabled() !== false;
    } catch {
        return false;
    }
}

export interface NotebookReadinessSourceLike {
    onDidChangeReadiness?(listener: (state: NotebookKernelReadinessState) => void): unknown;
}

/** Subscribe to readiness transitions and return an idempotent disposer. */
export function subscribeNotebookReadiness(source: NotebookReadinessSourceLike | undefined, listener: () => void): () => void {
    if (!source || typeof source.onDidChangeReadiness !== 'function') {
        return () => undefined;
    }
    try {
        const result = source.onDidChangeReadiness(() => listener());
        if (!result) {
            return () => undefined;
        }
        if (typeof result === 'function') {
            return result as () => void;
        }
        const disposable = result as { dispose?: () => void };
        if (typeof disposable.dispose === 'function') {
            return () => disposable.dispose?.();
        }
    } catch {
        // Optional readiness events must never break the host UI.
    }
    return () => undefined;
}
