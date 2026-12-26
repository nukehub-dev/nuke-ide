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
import {
    OutlineCellState,
    buildNotebookOutline,
    findCellByState,
    parseMarkdownHeadings,
    pruneCollapsedKeys,
    resolveOutlineSection,
    snapshotSectionHandles,
    toggleCollapsedKey
} from './notebook-outline-model';

describe('notebook outline', () => {
    it('parses headings while ignoring fenced blocks and escaped markers', () => {
        const source = [
            '# Intro',
            '```md',
            '# not a heading',
            '```',
            '\\# escaped',
            '## Inputs ##',
            'Setext not used',
            '~~~',
            '# fenced too',
            '~~~'
        ].join('\n');
        expect(parseMarkdownHeadings(source)).toEqual([
            { level: 1, text: 'Intro', line: 0 },
            { level: 2, text: 'Inputs', line: 5 }
        ]);
    });

    it('builds stable keys and code fallback labels', () => {
        const cells = [
            { handle: 4, cellKind: 1, source: '# Results\n## Figure 1' },
            { handle: 9, cellKind: 2, language: 'python', source: 'x = 1' },
            { handle: 12, cellKind: 2, language: 'python', source: '' }
        ];
        const model = buildNotebookOutline('doc-1', cells);
        expect(model.nodes.map((node) => [node.key, node.kind, node.title])).toEqual([
            ['doc-1:4:h0', 'heading', 'Results'],
            ['doc-1:4:h1', 'heading', 'Figure 1'],
            ['doc-1:9:cell', 'cell', 'x = 1'],
            ['doc-1:12:cell', 'cell', 'Code cell 2']
        ]);
        // Reordering cells keeps keys for the same handles.
        const reordered = buildNotebookOutline('doc-1', [cells[1], cells[0]]);
        expect(reordered.nodes.find((node) => node.cellHandle === 9)?.key).toBe('doc-1:9:cell');
        expect(reordered.nodes.find((node) => node.cellHandle === 4 && node.title === 'Figure 1')?.key).toBe('doc-1:4:h1');
    });

    it('resolves a section up to the next equal or higher heading without running anything', () => {
        const cells = [
            { handle: 0, cellKind: 1, source: '# Setup' },
            { handle: 1, cellKind: 2, source: 'import math' },
            { handle: 2, cellKind: 1, source: '## Inputs' },
            { handle: 3, cellKind: 2, source: 'a = 1' },
            { handle: 4, cellKind: 1, source: '## Results' },
            { handle: 5, cellKind: 2, source: 'print(a)' },
            { handle: 6, cellKind: 1, source: '# Next' },
            { handle: 7, cellKind: 2, source: 'b = 2' }
        ];
        const model = buildNotebookOutline('doc', cells);
        const setup = resolveOutlineSection(model, 'doc:0:h0', cells)!;
        // A top-level heading includes its subordinate headings' code cells.
        expect(setup.cellHandles).toEqual([1, 3, 5]);
        expect(setup.endIndex).toBe(6);
        const inputs = resolveOutlineSection(model, 'doc:2:h0', cells)!;
        expect(inputs.cellHandles).toEqual([3]);
        expect(inputs.endIndex).toBe(4);
        const snapshot = snapshotSectionHandles(inputs);
        expect(snapshot).toEqual([3]);
        snapshot.push(99);
        expect(inputs.cellHandles).toEqual([3]);
        expect(resolveOutlineSection(model, 'missing', cells)).toBeUndefined();
    });

    it('preserves collapse state across reorder and prunes removed keys', () => {
        let collapsed = toggleCollapsedKey(new Set(), 'doc:4:h0');
        collapsed = toggleCollapsedKey(collapsed, 'doc:9:cell');
        const before = buildNotebookOutline('doc', [
            { handle: 4, cellKind: 1, source: '# A' },
            { handle: 9, cellKind: 2, source: 'x' },
            { handle: 12, cellKind: 1, source: '# B' }
        ]);
        expect(pruneCollapsedKeys(collapsed, before)).toEqual(new Set(['doc:4:h0', 'doc:9:cell']));
        const after = buildNotebookOutline('doc', [
            { handle: 9, cellKind: 2, source: 'x' },
            { handle: 12, cellKind: 1, source: '# B' }
        ]);
        expect(pruneCollapsedKeys(collapsed, after)).toEqual(new Set(['doc:9:cell']));
    });

    it('finds running/failed/saved cells relative to a handle', () => {
        const cells = [
            { handle: 1, cellKind: 2, source: 'a' },
            { handle: 2, cellKind: 2, source: 'b' },
            { handle: 3, cellKind: 2, source: 'c' }
        ];
        const states = new Map<number, OutlineCellState>([
            [1, { cellHandle: 1, state: 'failed' }],
            [3, { cellHandle: 3, state: 'saved', hasSavedOutput: true }]
        ]);
        expect(findCellByState(cells, states, undefined)).toBe(1);
        expect(findCellByState(cells, states, 1, 'next')).toBe(3);
        expect(findCellByState(cells, states, 3, 'previous')).toBe(1);
        expect(findCellByState(cells, states, 99)).toBeUndefined();
    });
});
