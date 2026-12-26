// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { describe, expect, it } from 'vitest';
import { buildNotebookOutline } from '../results/notebook-outline-model';
import type { OutlineCellLike, OutlineCellState } from '../results/notebook-outline-model';
import { buildOutlinePanelModel } from './notebook-outline-panel-model';

const cells: OutlineCellLike[] = [
    { handle: 1, cellKind: 1, source: '# Load model\n\nIntro text' },
    { handle: 2, cellKind: 0, source: 'import numpy as np' },
    { handle: 3, cellKind: 1, source: '## Compare shields\n### Nested detail' },
    { handle: 4, cellKind: 0, source: 'compute transmission' },
    { handle: 5, cellKind: 1, source: '# Observations' }
];
const outline = buildNotebookOutline('doc#1', cells);

function states(entries: Array<[number, OutlineCellState['state']]>): Map<number, OutlineCellState> {
    return new Map(entries.map(([cellHandle, state]) => [cellHandle, { cellHandle, state }]));
}

describe('outline panel model', () => {
    it('preserves heading hierarchy, code children, current selection and execution badges', () => {
        const model = buildOutlinePanelModel({
            outline,
            states: states([
                [2, 'running'],
                [4, 'failed'],
                [5, 'saved']
            ]),
            selectedHandle: 4
        });
        expect(model.headingCount).toBe(4);
        expect(model.codeCount).toBe(2);
        expect(model.emptyReason).toBeUndefined();
        expect(model.rows.map((row) => [row.title, row.depth, row.stateLabel, row.isCurrent])).toEqual([
            ['Load model', 0, '', false],
            ['import numpy as np', 1, 'Running', false],
            ['Compare shields', 1, '', false],
            ['Nested detail', 2, '', false],
            ['compute transmission', 3, 'Failed', true],
            ['Observations', 0, 'Saved output', false]
        ]);
    });

    it('collapses descendants by stable key while keeping the heading row', () => {
        const headingKey = outline.nodes.find((node) => node.title === 'Compare shields')!.key;
        const collapsed = new Set([headingKey]);
        const model = buildOutlinePanelModel({ outline, collapsedKeys: collapsed });
        expect(model.rows.map((row) => row.title)).toEqual(['Load model', 'import numpy as np', 'Compare shields', 'Observations']);
        expect(model.rows.find((row) => row.title === 'Compare shields')).toMatchObject({ collapsed: true, hasChildren: true });
        expect(model.rows.find((row) => row.title === 'Load model')).toMatchObject({ collapsed: false, hasChildren: true });
    });

    it('filters headings or code labels while preserving ancestor hierarchy and match count', () => {
        const model = buildOutlinePanelModel({ outline, filter: 'transmission' });
        expect(model.filter).toBe('transmission');
        expect(model.matchCount).toBe(1);
        expect(model.rows.map((row) => [row.title, row.depth])).toEqual([
            ['Load model', 0],
            ['Compare shields', 1],
            ['Nested detail', 2],
            ['compute transmission', 3]
        ]);
        const headingFilter = buildOutlinePanelModel({ outline, filter: 'compare' });
        expect(headingFilter.matchCount).toBe(1);
        expect(headingFilter.rows.map((row) => row.title)).toEqual([
            'Load model',
            'Compare shields',
            'Nested detail',
            'compute transmission'
        ]);
    });

    it('expands collapsed branches while filtering and reports no matches distinctly', () => {
        const headingKey = outline.nodes.find((node) => node.title === 'Compare shields')!.key;
        const filtered = buildOutlinePanelModel({ outline, collapsedKeys: new Set([headingKey]), filter: 'compute' });
        expect(filtered.rows.some((row) => row.title === 'compute transmission')).toBe(true);
        const none = buildOutlinePanelModel({ outline, filter: 'no-such-heading' });
        expect(none.rows).toEqual([]);
        expect(none.matchCount).toBe(0);
        expect(none.emptyReason).toBe('no-matches');
        const empty = buildOutlinePanelModel({ outline: { documentKey: 'doc#1', nodes: [] } });
        expect(empty.emptyReason).toBe('no-items');
    });
});
