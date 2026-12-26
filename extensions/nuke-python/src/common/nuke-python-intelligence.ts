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
 * Target-aware Python editor intelligence contracts.
 *
 * All requests carry Core opaque target id + revision, the unsaved editor
 * source and a bounded cursor position. The backend runs the helper with the
 * exact target interpreter and returns bounded results; no code is persisted
 * or executed by the helper.
 *
 * @module nuke-python/common
 */

export const PYTHON_INTELLIGENCE_LIMITS = {
    maxSourceBytes: 1024 * 1024,
    maxOutputBytes: 2 * 1024 * 1024,
    maxCompletions: 200,
    maxHoverChars: 8192,
    maxDefinitions: 20,
    maxSignatures: 10,
    maxSignatureParameters: 20,
    timeoutMs: 5_000
} as const;

export interface PythonIntelligenceRequest {
    targetId: string;
    targetRevision: string;
    source: string;
    /** 1-based line. */
    line: number;
    /** 1-based column. */
    column: number;
    filePath?: string;
    cwd?: string;
}

export interface PythonCompletionItem {
    label: string;
    kind?: string;
    detail?: string;
    documentation?: string;
    insertText?: string;
}

export interface PythonCompletionResult {
    ok: boolean;
    items: PythonCompletionItem[];
    engine?: string;
    error?: string;
}

export interface PythonHoverResult {
    ok: boolean;
    contents: string[];
    engine?: string;
    error?: string;
}

export interface PythonDefinitionLocation {
    filePath: string;
    line: number;
    column: number;
    name?: string;
}

export interface PythonDefinitionResult {
    ok: boolean;
    locations: PythonDefinitionLocation[];
    engine?: string;
    error?: string;
}

export interface PythonSignatureParameter {
    label: string;
    documentation?: string;
}

export interface PythonSignature {
    label: string;
    documentation?: string;
    parameters: PythonSignatureParameter[];
    activeParameter?: number;
}

export interface PythonSignatureHelpResult {
    ok: boolean;
    signatures: PythonSignature[];
    activeSignature?: number;
    activeParameter?: number;
    engine?: string;
    error?: string;
}
