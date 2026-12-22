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
 * Pure helpers for creating a blank standard nbformat 4.5 notebook.
 *
 * The generated file uses the portable Python kernelspec hint and a single
 * empty code cell. Nothing here opens a document or starts a kernel.
 *
 * @module nuke-notebook/browser/ux
 */

import { generatePortablePythonKernelMetadata } from '../../common/notebook-file-contract';

export const DEFAULT_NOTEBOOK_FILENAME = 'untitled.ipynb';

const CELL_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Normalize a save dialog path or filename to one canonical `.ipynb` suffix.
 * Repeated `.ipynb` suffixes collapse to a single lowercase extension.
 */
export function normalizeNotebookFilePath(input: string): string {
    const original = typeof input === 'string' ? input : '';
    if (!original.trim()) {
        return DEFAULT_NOTEBOOK_FILENAME;
    }
    const collapsed = original.replace(/(?:\.ipynb)+$/i, '.ipynb');
    const withExtension = /\.ipynb$/i.test(collapsed) ? collapsed : `${collapsed}.ipynb`;
    return withExtension.replace(/\.ipynb$/i, '.ipynb');
}

/** True for a valid nbformat 4.5 cell id token. */
export function isValidNotebookCellId(value: unknown): value is string {
    return typeof value === 'string' && CELL_ID_PATTERN.test(value);
}

/** Generate a valid nbformat 4.5 cell id token. */
export function generateNotebookCellId(): string {
    const cryptoApi = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
    if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
        return cryptoApi
            .randomUUID()
            .replace(/[^A-Za-z0-9_-]/g, '')
            .slice(0, 32);
    }
    const random = Math.random().toString(36).slice(2, 12);
    return `cell-${Date.now().toString(36)}-${random}`.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
}

/** Build the parsed object for a blank standard nbformat 4.5 notebook. */
export function createBlankNotebookDocument(options?: {
    readonly cellId?: string;
    readonly includeInitialCell?: boolean;
}): Record<string, unknown> {
    const cellId = isValidNotebookCellId(options?.cellId) ? options!.cellId! : generateNotebookCellId();
    const cells =
        options?.includeInitialCell === false
            ? []
            : [
                  {
                      cell_type: 'code',
                      id: cellId,
                      execution_count: null,
                      metadata: {},
                      outputs: [],
                      source: []
                  }
              ];
    return {
        cells,
        metadata: generatePortablePythonKernelMetadata(),
        nbformat: 4,
        nbformat_minor: 5
    };
}

/** Serialize a blank standard nbformat 4.5 notebook JSON document. */
export function createBlankNotebookJson(options?: { readonly cellId?: string; readonly includeInitialCell?: boolean }): string {
    return `${JSON.stringify(createBlankNotebookDocument(options), null, 2)}\n`;
}
