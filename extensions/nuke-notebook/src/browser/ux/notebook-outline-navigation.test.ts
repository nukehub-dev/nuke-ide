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
import { buildNotebookOutline } from '../results/notebook-outline-model';
import {
    buildOutlinePickerRows,
    deriveCellStates,
    describeCellOutputNames,
    findCellWithState,
    outlineHeadingKeys,
    resolveRunSectionHandles,
    toOutlineCells
} from './notebook-outline-navigation';
import type { NavigationCellLike } from './notebook-outline-navigation';

const MARKDOWN = 1;
const CODE = 2;

function codeCell(handle: number, source: string, extra: Partial<NavigationCellLike> = {}): NavigationCellLike {
    return { handle, cellKind: CODE, language: 'python', source, outputs: [], ...extra };
}

function markdownCell(handle: number, source: string): NavigationCellLike {
    return { handle, cellKind: MARKDOWN, language: 'markdown', source, outputs: [] };
}

describe('notebook-outline-navigation', () => {
    it('maps model cells to outline cells with safe output labels', () => {
        const cells: NavigationCellLike[] = [
            markdownCell(1, '# Intro\n## Setup'),
            {
                handle: 2,
                cellKind: CODE,
                language: 'python',
                text: 'x = 1',
                outputs: [
                    { outputs: [{ mime: 'image/png' }] },
                    { outputs: [{ mime: 'application/json' }] },
                    { outputs: [{ mime: 'image/jpeg' }] }
                ]
            }
        ];
        expect(describeCellOutputNames(cells[1])).toEqual(['Figure 1', 'Output 1', 'Figure 2']);
        const outlineCells = toOutlineCells(cells);
        expect(outlineCells).toEqual([
            { handle: 1, cellKind: MARKDOWN, language: 'markdown', source: '# Intro\n## Setup' },
            {
                handle: 2,
                cellKind: CODE,
                language: 'python',
                source: 'x = 1',
                outputNames: ['Figure 1', 'Output 1', 'Figure 2']
            }
        ]);
    });

    it('derives running, queued, failed, saved and idle states', () => {
        const cells: NavigationCellLike[] = [
            codeCell(1, 'a = 1', { internalMetadata: { lastRunSuccess: true } }),
            codeCell(2, 'b = 2', { outputs: [{ outputs: [{ mime: 'text/plain' }] }] }),
            codeCell(3, 'c = 3', { internalMetadata: { lastRunSuccess: false } }),
            codeCell(4, 'd = 4'),
            codeCell(5, 'e = 5'),
            codeCell(6, 'f = 6')
        ];
        const states = deriveCellStates(cells, { activeCellHandles: [4], queuedCellHandles: [5, 6] });
        expect(states.get(1)?.state).toBe('idle');
        expect(states.get(1)?.lastRunSuccess).toBe(true);
        expect(states.get(2)?.state).toBe('saved');
        expect(states.get(2)?.hasSavedOutput).toBe(true);
        expect(states.get(3)?.state).toBe('failed');
        expect(states.get(3)?.lastRunSuccess).toBe(false);
        expect(states.get(4)?.state).toBe('running');
        expect(states.get(5)?.state).toBe('queued');
        expect(states.get(6)?.state).toBe('queued');
    });

    it('marks cells with saved notebook error outputs as failed when runtime metadata is absent', () => {
        const cells: NavigationCellLike[] = [
            codeCell(1, '1 / 0', {
                outputs: [{ outputs: [{ mime: 'application/vnd.code.notebook.error' }, { mime: 'text/plain' }] }]
            }),
            codeCell(2, 'print("ok")', { outputs: [{ outputs: [{ mime: 'text/plain' }] }] }),
            codeCell(3, '1 / 0', {
                outputs: [{ outputs: [{ mime: 'application/vnd.jupyter.error' }] }]
            })
        ];
        const states = deriveCellStates(cells);
        expect(states.get(1)?.state).toBe('failed');
        expect(states.get(2)?.state).toBe('saved');
        expect(states.get(3)?.state).toBe('failed');
        expect(findCellWithState(cells, states, ['failed'])).toBe(1);
        expect(findCellWithState(cells, states, ['failed'], 1, 'next')).toBe(3);
    });

    it('finds failure and running cells in both directions without wrapping', () => {
        const cells = [codeCell(1, 'a'), codeCell(2, 'b'), codeCell(3, 'c'), codeCell(4, 'd')];
        const states = deriveCellStates(cells, { activeCellHandles: [2], queuedCellHandles: [4] });
        const failedMap = new Map(states);
        failedMap.set(1, { cellHandle: 1, state: 'failed', lastRunSuccess: false, hasSavedOutput: false });
        failedMap.set(3, { cellHandle: 3, state: 'failed', lastRunSuccess: false, hasSavedOutput: false });
        expect(findCellWithState(cells, states, ['running'])).toBe(2);
        expect(findCellWithState(cells, states, ['running'], 2, 'next')).toBeUndefined();
        expect(findCellWithState(cells, failedMap, ['failed'])).toBe(1);
        expect(findCellWithState(cells, failedMap, ['failed'], 1, 'next')).toBe(3);
        expect(findCellWithState(cells, failedMap, ['failed'], 3, 'previous')).toBe(1);
        expect(findCellWithState(cells, failedMap, ['failed'], undefined, 'previous')).toBe(3);
        expect(findCellWithState(cells, failedMap, ['failed'], 99, 'next')).toBeUndefined();
    });

    it('resolves Run Section snapshots from the nearest preceding heading or current code cell', () => {
        const cells: NavigationCellLike[] = [
            markdownCell(0, '# Setup'),
            codeCell(1, 'import math'),
            markdownCell(2, '## Inputs'),
            codeCell(3, 'a = 1'),
            markdownCell(4, '## Results'),
            codeCell(5, 'print(a)'),
            markdownCell(6, '# Next'),
            codeCell(7, 'b = 2')
        ];
        const outlineCells = toOutlineCells(cells);
        const inputs = resolveRunSectionHandles('doc', outlineCells, 3);
        expect(inputs.source).toBe('section');
        expect(inputs.headingTitle).toBe('Inputs');
        expect(inputs.handles).toEqual([3]);
        const setup = resolveRunSectionHandles('doc', outlineCells, 1);
        expect(setup.handles).toEqual([1, 3, 5]);
        expect(setup.headingTitle).toBe('Setup');
        const results = resolveRunSectionHandles('doc', outlineCells, 5);
        expect(results.handles).toEqual([5]);
        const headingCell = resolveRunSectionHandles('doc', outlineCells, 4);
        expect(headingCell.headingTitle).toBe('Results');
        expect(headingCell.handles).toEqual([5]);
        const next = resolveRunSectionHandles('doc', outlineCells, 7);
        expect(next.headingTitle).toBe('Next');
        expect(next.handles).toEqual([7]);
        // The returned array is a snapshot; mutating it does not affect the model.
        const snapshot = resolveRunSectionHandles('doc', outlineCells, 1).handles;
        snapshot.push(99);
        expect(resolveRunSectionHandles('doc', outlineCells, 1).handles).toEqual([1, 3, 5]);
    });

    it('falls back to the current code cell with no heading, and returns none for markdown or empty sections', () => {
        const noHeading: NavigationCellLike[] = [markdownCell(0, 'Intro text'), codeCell(1, 'x = 1')];
        const outlineCells = toOutlineCells(noHeading);
        expect(resolveRunSectionHandles('doc', outlineCells, 1)).toEqual({ handles: [1], source: 'cell' });
        expect(resolveRunSectionHandles('doc', outlineCells, undefined)).toEqual({ handles: [], source: 'none' });
        expect(resolveRunSectionHandles('doc', outlineCells, 0)).toEqual({ handles: [], source: 'none' });
        expect(resolveRunSectionHandles('doc', [], undefined)).toEqual({ handles: [], source: 'none' });

        const emptySection: NavigationCellLike[] = [markdownCell(10, '# Empty'), markdownCell(11, '# Filled'), codeCell(12, 'y = 2')];
        const emptyOutline = toOutlineCells(emptySection);
        const empty = resolveRunSectionHandles('doc', emptyOutline, 10);
        expect(empty.handles).toEqual([]);
        expect(empty.source).toBe('none');
        expect(empty.headingTitle).toBe('Empty');
        expect(resolveRunSectionHandles('doc', emptyOutline, 12).handles).toEqual([12]);
    });

    it('builds indented outline picker rows and hides descendants of collapsed headings', () => {
        const cells = [
            markdownCell(0, '# Setup'),
            codeCell(1, 'import math', { outputs: [{ outputs: [{ mime: 'image/png' }] }] }),
            markdownCell(2, '## Inputs'),
            codeCell(3, 'a = 1'),
            markdownCell(4, '# Results'),
            codeCell(5, 'print(a)')
        ];
        const outlineCells = toOutlineCells(cells);
        const outline = buildNotebookOutline('doc', outlineCells);
        const expanded = buildOutlinePickerRows(outline);
        expect(expanded.map((row) => row.label)).toEqual([
            '▾ Setup',
            '  import math',
            '  ▾ Inputs',
            '    a = 1',
            '▾ Results',
            '  print(a)'
        ]);
        expect(expanded[0].kind).toBe('heading');
        expect(expanded[0].level).toBe(1);
        expect(expanded[0].description).toBe('Heading level 1');
        expect(expanded[1].detail).toBe('Figure 1');
        expect(expanded[2].indent).toBe('  ');

        expect(outlineHeadingKeys(outline)).toEqual(['doc:0:h0', 'doc:2:h0', 'doc:4:h0']);
        const collapsed = buildOutlinePickerRows(outline, new Set(['doc:0:h0']));
        expect(collapsed.map((row) => row.label)).toEqual(['▸ Setup', '▾ Results', '  print(a)']);
        expect(collapsed[0].collapsed).toBe(true);
        expect(collapsed[0].description).toContain('collapsed');
    });
});
