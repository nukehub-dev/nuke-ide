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

import { describe, expect, it } from 'vitest';
import { parseNotebookDocument } from '../../common/notebook-file-contract';
import {
    DEFAULT_NOTEBOOK_FILENAME,
    createBlankNotebookDocument,
    createBlankNotebookJson,
    generateNotebookCellId,
    isValidNotebookCellId,
    normalizeNotebookFilePath
} from './notebook-new-notebook';

describe('notebook-new-notebook', () => {
    it('normalizes notebook paths to a single canonical .ipynb suffix', () => {
        expect(normalizeNotebookFilePath('')).toBe(DEFAULT_NOTEBOOK_FILENAME);
        expect(normalizeNotebookFilePath('   ')).toBe(DEFAULT_NOTEBOOK_FILENAME);
        expect(normalizeNotebookFilePath('notes')).toBe('notes.ipynb');
        expect(normalizeNotebookFilePath('/workspace/notes')).toBe('/workspace/notes.ipynb');
        expect(normalizeNotebookFilePath('notes.ipynb')).toBe('notes.ipynb');
        expect(normalizeNotebookFilePath('notes.ipynb.ipynb')).toBe('notes.ipynb');
        expect(normalizeNotebookFilePath('notes.IPYNB')).toBe('notes.ipynb');
        expect(normalizeNotebookFilePath('notes.IPYNB.ipynb')).toBe('notes.ipynb');
    });

    it('generates standard nbformat 4.5 blank notebook JSON with one inert code cell', () => {
        const json = createBlankNotebookJson({ cellId: 'cell-1' });
        expect(json.endsWith('\n')).toBe(true);
        const raw = JSON.parse(json);
        expect(raw.nbformat).toBe(4);
        expect(raw.nbformat_minor).toBe(5);
        expect(raw.metadata).toEqual({
            kernelspec: {
                display_name: 'Python 3 (ipykernel)',
                language: 'python',
                name: 'python3'
            },
            language_info: { name: 'python' }
        });
        expect(raw.cells).toEqual([
            {
                cell_type: 'code',
                id: 'cell-1',
                execution_count: null,
                metadata: {},
                outputs: [],
                source: []
            }
        ]);
        const parsed = parseNotebookDocument(json);
        expect(parsed.valid).toBe(true);
        if (parsed.valid) {
            expect(parsed.nbformatMinor).toBe(5);
            expect(parsed.document.cells).toHaveLength(1);
        }

        const empty = JSON.parse(createBlankNotebookJson({ includeInitialCell: false })) as {
            cells: unknown[];
            metadata: Record<string, unknown>;
        };
        expect(empty.cells).toEqual([]);
        expect(empty.metadata.kernelspec).toEqual({
            display_name: 'Python 3 (ipykernel)',
            language: 'python',
            name: 'python3'
        });
    });

    it('generates valid unique cell ids and ignores invalid explicit ids', () => {
        const first = createBlankNotebookDocument();
        const second = createBlankNotebookDocument();
        const cellsA = first.cells as Array<{ id: string }>;
        const cellsB = second.cells as Array<{ id: string }>;
        expect(isValidNotebookCellId(cellsA[0].id)).toBe(true);
        expect(isValidNotebookCellId(cellsB[0].id)).toBe(true);
        expect(cellsA[0].id).not.toBe(cellsB[0].id);
        const generated = generateNotebookCellId();
        expect(isValidNotebookCellId(generated)).toBe(true);
        const fallback = createBlankNotebookDocument({ cellId: 'invalid id with spaces' });
        const fallbackCells = fallback.cells as Array<{ id: string }>;
        expect(isValidNotebookCellId(fallbackCells[0].id)).toBe(true);
        expect(fallbackCells[0].id).not.toBe('invalid id with spaces');
    });
});
