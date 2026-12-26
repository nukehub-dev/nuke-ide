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
import type { NavigationCellLike } from '../../ux/notebook-outline-navigation';
import {
    buildEmbeddedOutlineModel,
    outlineAnnouncement,
    parseNotebookInputsMetadata,
    revalidateSectionHandles,
    sanitizeRelativeArtifactPath
} from './notebook-workbench-outline-model';

function markdown(handle: number, source: string): NavigationCellLike {
    return { handle, cellKind: 1, source };
}

function code(handle: number, source: string, extra: Partial<NavigationCellLike> = {}): NavigationCellLike {
    return { handle, cellKind: 2, language: 'python', source, outputs: [], ...extra };
}

function studyCells(): NavigationCellLike[] {
    return [
        markdown(10, '# Gamma shielding study\n\nCompare the fraction of photons transmitted.'),
        markdown(11, '## Load the model'),
        code(12, 'import numpy as np\nmu = {"Concrete": 0.15, "Steel": 0.46}'),
        markdown(13, '## Compare shields'),
        code(14, 'limit = 20\nprint(limit)'),
        markdown(15, '## Observations\n\nIllustrative coefficients only.')
    ];
}

describe('embedded Workbench outline model', () => {
    it('uses a single leading H1 as the document label and numbers H2 sections 01..03', () => {
        const model = buildEmbeddedOutlineModel({
            documentKey: 'doc-1',
            cells: studyCells(),
            selectedHandle: 13
        });
        expect(model.documentTitle).toBe('Gamma shielding study');
        expect(model.headingCount).toBe(3);
        expect(model.codeCount).toBe(2);
        expect(model.rows.map((row) => [row.kind, row.title, row.indexLabel])).toEqual([
            ['heading', 'Load the model', '01'],
            ['heading', 'Compare shields', '02'],
            ['heading', 'Observations', '03']
        ]);
        expect(model.rows.some((row) => row.title === 'Gamma shielding study')).toBe(false);
        expect(model.rows.every((row) => row.kind === 'heading')).toBe(true);
        expect(model.rows.find((row) => row.title === 'Compare shields')?.isCurrent).toBe(true);
        expect(model.currentKey).toBe(model.rows.find((row) => row.title === 'Compare shields')?.key);
        expect(model.effectiveShowCode).toBe(false);
    });

    it('shows code rows behind the explicit expand toggle with stable hierarchy', () => {
        const model = buildEmbeddedOutlineModel({
            documentKey: 'doc-1',
            cells: studyCells(),
            showCode: true
        });
        expect(model.effectiveShowCode).toBe(true);
        expect(model.rows.map((row) => [row.kind, row.title, row.depth])).toEqual([
            ['heading', 'Load the model', 0],
            ['cell', 'import numpy as np', 1],
            ['heading', 'Compare shields', 0],
            ['cell', 'limit = 20', 1],
            ['heading', 'Observations', 0]
        ]);
        expect(model.rows.filter((row) => row.kind === 'heading').map((row) => row.indexLabel)).toEqual(['01', '02', '03']);
    });

    it('keeps two H1s navigable instead of suppressing either', () => {
        const model = buildEmbeddedOutlineModel({
            documentKey: 'doc-two',
            cells: [markdown(1, '# First part'), code(2, 'a = 1'), markdown(3, '# Second part')]
        });
        expect(model.documentTitle).toBeUndefined();
        expect(model.rows.map((row) => [row.title, row.indexLabel])).toEqual([
            ['First part', '01'],
            ['Second part', '02']
        ]);
    });

    it('keeps duplicate heading names navigable with stable keys and ordinals', () => {
        const cells = [markdown(5, '## Results'), code(6, 'x = 1'), markdown(7, '## Results')];
        const model = buildEmbeddedOutlineModel({ documentKey: 'doc-dup', cells });
        expect(model.rows.map((row) => row.title)).toEqual(['Results', 'Results']);
        expect(model.rows.map((row) => row.indexLabel)).toEqual(['01', '02']);
        const firstKey = model.rows[0].key;
        const secondKey = model.rows[1].key;
        expect(firstKey).not.toBe(secondKey);
        expect(firstKey).toContain(':5:h0');
        expect(secondKey).toContain(':7:h0');
    });

    it('navigates multiple headings in one Markdown cell and nested sections', () => {
        const cells = [markdown(3, '## Root\n### Child\n## Sibling'), code(4, 'y = 2')];
        const model = buildEmbeddedOutlineModel({ documentKey: 'doc-multi', cells, showCode: true });
        expect(model.headingCount).toBe(3);
        expect(model.rows.map((row) => [row.kind, row.title, row.indexLabel, row.depth])).toEqual([
            ['heading', 'Root', '01', 0],
            ['heading', 'Child', '01.1', 1],
            ['heading', 'Sibling', '02', 0],
            ['cell', 'y = 2', undefined, 1]
        ]);
        expect(model.rows.map((row) => row.key)).toEqual(['doc-multi:3:h0', 'doc-multi:3:h1', 'doc-multi:3:h2', 'doc-multi:4:cell']);
    });

    it('ignores headings inside fenced Markdown blocks', () => {
        const source = ['# Document', '```md', '## Not a section', '```', '## Real section'].join('\n');
        const model = buildEmbeddedOutlineModel({ documentKey: 'doc-fence', cells: [markdown(1, source)] });
        expect(model.documentTitle).toBe('Document');
        expect(model.rows.map((row) => row.title)).toEqual(['Real section']);
    });

    it('filters cells by standard cell tags and shows their parent headings', () => {
        const cells = [
            markdown(10, '# Study\n\n## Parameters'),
            code(11, 'thickness = 20', { metadata: { metadata: { tags: ['parameters', 'tutorial'] } } }),
            markdown(12, '## Results'),
            code(13, 'print(thickness)', { metadata: { tags: ['results'] } })
        ];
        const byTag = buildEmbeddedOutlineModel({ documentKey: 'doc-tags', cells, filter: 'tutorial' });
        expect(byTag.matchCount).toBe(1);
        expect(byTag.rows.map((row) => [row.kind, row.title])).toEqual([
            ['heading', 'Parameters'],
            ['cell', 'thickness = 20']
        ]);
        const byRawTag = buildEmbeddedOutlineModel({ documentKey: 'doc-tags', cells, filter: 'RES' });
        expect(byRawTag.rows.map((row) => row.title)).toEqual(['Results', 'print(thickness)']);
    });

    it('filters heading and code labels, preserves matching counts and reports no matches', () => {
        const model = buildEmbeddedOutlineModel({
            documentKey: 'doc-1',
            cells: studyCells(),
            filter: 'compare'
        });
        expect(model.filterActive).toBe(true);
        expect(model.matchCount).toBe(1);
        expect(model.effectiveShowCode).toBe(true);
        expect(model.rows.map((row) => row.title)).toEqual(['Compare shields', 'limit = 20']);
        expect(outlineAnnouncement(model)).toBe('1 match for "compare"');

        const codeMatch = buildEmbeddedOutlineModel({
            documentKey: 'doc-1',
            cells: studyCells(),
            filter: 'limit'
        });
        expect(codeMatch.matchCount).toBe(1);
        expect(codeMatch.rows.map((row) => row.title)).toEqual(['Compare shields', 'limit = 20']);

        const missing = buildEmbeddedOutlineModel({
            documentKey: 'doc-1',
            cells: studyCells(),
            filter: 'no-such-heading'
        });
        expect(missing.rows).toEqual([]);
        expect(missing.matchCount).toBe(0);
        expect(missing.emptyReason).toBe('no-matches');
        expect(outlineAnnouncement(missing)).toBe('0 matches for "no-such-heading"');
        expect(outlineAnnouncement(buildEmbeddedOutlineModel({ documentKey: 'doc-1', cells: studyCells() }))).toBe(
            '3 headings, 2 code cells'
        );
    });

    it('shows code labels by default when there are no headings', () => {
        const cells = [code(1, 'import numpy as np'), code(2, 'print("hello")')];
        const model = buildEmbeddedOutlineModel({ documentKey: 'doc-code', cells });
        expect(model.hasCells).toBe(true);
        expect(model.hasHeadings).toBe(false);
        expect(model.headingCount).toBe(0);
        expect(model.effectiveShowCode).toBe(true);
        expect(model.rows.map((row) => [row.kind, row.title])).toEqual([
            ['cell', 'import numpy as np'],
            ['cell', 'print("hello")']
        ]);
    });

    it('reports an empty notebook with no rows and no section action', () => {
        const model = buildEmbeddedOutlineModel({ documentKey: 'doc-empty', cells: [] });
        expect(model.hasCells).toBe(false);
        expect(model.emptyReason).toBe('no-cells');
        expect(model.rows).toEqual([]);
        expect(model.sectionAction).toBeUndefined();
        expect(model.inputs).toEqual([]);
    });

    it('handles one hundred headings efficiently with stable numbering', () => {
        const cells: NavigationCellLike[] = [markdown(1, '# Stress')];
        for (let index = 1; index <= 100; index += 1) {
            cells.push(markdown(index + 1, `## Section ${String(index).padStart(3, '0')}`));
        }
        const started = Date.now();
        const model = buildEmbeddedOutlineModel({ documentKey: 'doc-100', cells });
        const elapsed = Date.now() - started;
        expect(model.rows).toHaveLength(100);
        expect(model.rows[0].indexLabel).toBe('01');
        expect(model.rows[99].indexLabel).toBe('100');
        expect(model.rows[99].title).toBe('Section 100');
        expect(elapsed).toBeLessThan(1500);
    });

    it('resolves the current section from selection, passive scroll and clicked duplicate rows', () => {
        const cells = studyCells();
        const bySelection = buildEmbeddedOutlineModel({
            documentKey: 'doc-1',
            cells,
            selectedHandle: 12
        });
        const selectedRow = bySelection.rows.find((row) => row.isCurrent);
        expect(selectedRow?.title).toBe('Load the model');
        expect(selectedRow?.isRunTarget).toBe(true);
        expect(bySelection.runTargetKey).toBe(selectedRow?.key);
        expect(bySelection.sectionAction?.label).toBe('Selected section · Load the model');

        const passiveScroll = buildEmbeddedOutlineModel({
            documentKey: 'doc-1',
            cells,
            selectedHandle: 12,
            visibleHandle: 14,
            preferSelected: false
        });
        const viewingRow = passiveScroll.rows.find((row) => row.title === 'Compare shields');
        const runTargetRow = passiveScroll.rows.find((row) => row.title === 'Load the model');
        expect(viewingRow).toMatchObject({ isCurrent: true, isRunTarget: false });
        expect(runTargetRow).toMatchObject({ isCurrent: false, isRunTarget: true });
        expect(passiveScroll.runTargetKey).toBe(runTargetRow?.key);
        expect(passiveScroll.currentKey).toBe(viewingRow?.key);
        expect(passiveScroll.sectionAction).toMatchObject({
            scope: 'section',
            label: 'Selected section · Load the model',
            headingTitle: 'Load the model'
        });

        const codeOnly = [code(1, 'a = 1'), code(2, 'b = 2')];
        const scrolledCode = buildEmbeddedOutlineModel({
            documentKey: 'doc-code',
            cells: codeOnly,
            selectedHandle: 1,
            visibleHandle: 2,
            preferSelected: false
        });
        expect(scrolledCode.rows.find((row) => row.cellHandle === 2)?.isCurrent).toBe(true);
        expect(scrolledCode.rows.find((row) => row.cellHandle === 1)?.isRunTarget).toBe(true);
        expect(scrolledCode.sectionAction).toMatchObject({ scope: 'cell', label: 'Selected cell', handles: [1] });
        expect(scrolledCode.runTargetKey).toBe(scrolledCode.rows.find((row) => row.cellHandle === 1)?.key);

        const multi = [markdown(3, '## Alpha\n## Beta'), code(4, 'x = 1')];
        const clicked = buildEmbeddedOutlineModel({
            documentKey: 'doc-m',
            cells: multi,
            selectedHandle: 3,
            preferredKey: 'doc-m:3:h0'
        });
        expect(clicked.rows.find((row) => row.isCurrent)?.title).toBe('Alpha');
        const defaultResolution = buildEmbeddedOutlineModel({
            documentKey: 'doc-m',
            cells: multi,
            selectedHandle: 3
        });
        expect(defaultResolution.rows.find((row) => row.isCurrent)?.title).toBe('Beta');
    });

    it('marks running, failed and queued section badges and exposes jump handles', () => {
        const cells = [
            markdown(1, '# Study'),
            markdown(2, '## Run'),
            code(3, 'a = 1'),
            markdown(4, '## Fail'),
            code(5, 'b = 1', { internalMetadata: { lastRunSuccess: false, runStartTime: 100, runEndTime: 400 } }),
            markdown(6, '## Queue'),
            code(7, 'c = 1')
        ];
        const model = buildEmbeddedOutlineModel({
            documentKey: 'doc-states',
            cells,
            sessionState: { activeCellHandles: [3], queuedCellHandles: [7] }
        });
        expect(model.runningHandle).toBe(3);
        expect(model.failureHandle).toBe(5);
        expect(model.rows.find((row) => row.title === 'Run')?.badgeTone).toBe('running');
        expect(model.rows.find((row) => row.title === 'Fail')?.badgeTone).toBe('failed');
        expect(model.rows.find((row) => row.title === 'Queue')?.badgeTone).toBe('queued');
        expect(model.rows.find((row) => row.title === 'Run')?.badgeLabel).toBe('Running');
        expect(model.rows.find((row) => row.title === 'Study')).toBeUndefined();
    });

    it('aggregates nested section badges from descendant cells without scanning all cells per heading', () => {
        const cells = [
            markdown(1, '## Parent'),
            markdown(2, '### Child'),
            code(3, 'x = 1'),
            markdown(4, '## Sibling'),
            code(5, 'y = 2', { internalMetadata: { lastRunSuccess: false } })
        ];
        const model = buildEmbeddedOutlineModel({
            documentKey: 'doc-nested',
            cells,
            sessionState: { activeCellHandles: [3], queuedCellHandles: [] }
        });
        expect(model.rows.find((row) => row.title === 'Parent')?.badgeTone).toBe('running');
        expect(model.rows.find((row) => row.title === 'Child')?.badgeTone).toBe('running');
        expect(model.rows.find((row) => row.title === 'Sibling')?.badgeTone).toBe('failed');
    });

    it('snapshots section handles and revalidates them against live cells', () => {
        const cells = studyCells();
        const model = buildEmbeddedOutlineModel({
            documentKey: 'doc-1',
            cells,
            selectedHandle: 13
        });
        expect(model.sectionAction).toMatchObject({
            scope: 'section',
            enabled: true,
            handles: [14],
            headingTitle: 'Compare shields'
        });
        const snapshot = model.sectionAction?.handles ?? [];
        expect(revalidateSectionHandles(snapshot, [10, 11, 12, 13, 14, 15])).toEqual({ ok: true, handles: [14] });
        expect(revalidateSectionHandles(snapshot, [10, 11, 12, 13, 15])).toEqual({ ok: false, missing: [14] });

        const emptySection = buildEmbeddedOutlineModel({
            documentKey: 'doc-1',
            cells,
            selectedHandle: 15
        });
        expect(emptySection.sectionAction?.enabled).toBe(false);
        expect(emptySection.sectionAction?.handles).toEqual([]);
        expect(emptySection.sectionAction?.disabledReason).toBe('This section has no code cells to run.');

        const unavailable = buildEmbeddedOutlineModel({
            documentKey: 'doc-1',
            cells,
            selectedHandle: 13,
            sectionUnavailableReason: 'This notebook is read-only.'
        });
        expect(unavailable.sectionAction?.enabled).toBe(false);
        expect(unavailable.sectionAction?.disabledReason).toBe('This notebook is read-only.');

        const nativeDisabled = buildEmbeddedOutlineModel({
            documentKey: 'doc-1',
            cells,
            selectedHandle: 13,
            runSectionAvailable: false
        });
        expect(nativeDisabled.sectionAction).toBeUndefined();
        expect(nativeDisabled.runTargetKey).toBeUndefined();
        expect(nativeDisabled.rows.some((row) => row.isRunTarget)).toBe(false);
    });

    it('hides collapsed children but reveals matching children during filtering', () => {
        const cells = [markdown(1, '# Doc'), markdown(2, '## Parent'), markdown(3, '### Child'), code(4, 'x = 1')];
        const collapsed = buildEmbeddedOutlineModel({
            documentKey: 'doc-collapse',
            cells,
            collapsedKeys: new Set(['doc-collapse:2:h0'])
        });
        expect(collapsed.rows.map((row) => row.title)).toEqual(['Parent']);
        expect(collapsed.rows[0].collapsed).toBe(true);
        expect(collapsed.rows[0].hasChildren).toBe(true);
        expect(collapsed.rows[0].badgeTone).toBeUndefined();

        const filtered = buildEmbeddedOutlineModel({
            documentKey: 'doc-collapse',
            cells,
            collapsedKeys: new Set(['doc-collapse:2:h0']),
            filter: 'child'
        });
        expect(filtered.rows.map((row) => row.title)).toEqual(['Parent', 'Child', 'x = 1']);
    });
});

describe('notebook inputs provenance', () => {
    const provenance = {
        schemaVersion: 1,
        recipeId: 'openmc-statepoint',
        recipeVersion: '1.2.0',
        title: 'Statepoint review',
        origin: 'OpenMC',
        artifactKind: 'openmc-statepoint',
        artifactPath: 'run/statepoint.h5',
        capturedAt: '2026-12-23T10:00:00.000Z',
        dependencies: ['openmc']
    };

    it('reads the namespaced provenance from bare metadata and the nbformat wrapper', () => {
        const bare = parseNotebookInputsMetadata({
            'nuke-notebook': { version: 1, provenance }
        });
        const wrapped = parseNotebookInputsMetadata({
            nbformat: 4,
            nbformat_minor: 5,
            cells: [],
            metadata: { 'nuke-notebook': { version: 1, provenance } }
        });
        for (const items of [bare, wrapped]) {
            expect(items).toHaveLength(1);
            expect(items[0]).toMatchObject({
                name: 'statepoint.h5',
                path: 'run/statepoint.h5',
                kind: 'openmc-statepoint',
                origin: 'OpenMC',
                title: 'Statepoint review',
                recipeId: 'openmc-statepoint'
            });
            expect(JSON.stringify(items)).not.toContain('/home');
        }
    });

    it('hides the block for plain notebook metadata and absent provenance', () => {
        expect(parseNotebookInputsMetadata(undefined)).toEqual([]);
        expect(parseNotebookInputsMetadata({ kernelspec: { name: 'python3' } })).toEqual([]);
        expect(parseNotebookInputsMetadata({ 'nuke-notebook': { version: 1 } })).toEqual([]);
        expect(parseNotebookInputsMetadata({ nbformat: 4, metadata: { kernelspec: {} } })).toEqual([]);
    });

    it('fails closed for unknown schema versions, missing recipe ids and legacy arrays', () => {
        expect(
            parseNotebookInputsMetadata({
                'nuke-notebook': { version: 2, provenance }
            })
        ).toEqual([]);
        expect(
            parseNotebookInputsMetadata({
                'nuke-notebook': { version: 1, provenance: { ...provenance, schemaVersion: 2 } }
            })
        ).toEqual([]);
        expect(
            parseNotebookInputsMetadata({
                'nuke-notebook': { version: 1, provenance: { ...provenance, recipeId: '' } }
            })
        ).toEqual([]);
        expect(
            parseNotebookInputsMetadata({
                'nuke-notebook': { version: 1, provenance: { ...provenance, inputs: [{ path: 'materials.csv' }] } }
            })
        ).toEqual([]);
    });

    it('never exposes absolute paths, traversal or machine URI forms', () => {
        expect(sanitizeRelativeArtifactPath('run/statepoint.h5')).toBe('run/statepoint.h5');
        expect(sanitizeRelativeArtifactPath('run\\statepoint.h5')).toBe('run/statepoint.h5');
        expect(sanitizeRelativeArtifactPath('/home/user/study/materials.csv')).toBeUndefined();
        expect(sanitizeRelativeArtifactPath('../secret.csv')).toBeUndefined();
        expect(sanitizeRelativeArtifactPath('run/../secret.csv')).toBeUndefined();
        expect(sanitizeRelativeArtifactPath('C:\\Users\\x\\data.csv')).toBeUndefined();
        expect(sanitizeRelativeArtifactPath('file:///workspace/data.csv')).toBeUndefined();
        expect(sanitizeRelativeArtifactPath('~/data.csv')).toBeUndefined();

        const absoluteOnly = parseNotebookInputsMetadata({
            'nuke-notebook': {
                version: 1,
                provenance: { schemaVersion: 1, recipeId: 'r', artifactPath: '/home/user/data.csv' }
            }
        });
        expect(absoluteOnly).toEqual([]);

        const withFallbackName = parseNotebookInputsMetadata({
            'nuke-notebook': {
                version: 1,
                provenance: {
                    schemaVersion: 1,
                    recipeId: 'r',
                    title: 'Data preview',
                    artifactKind: 'csv',
                    artifactPath: '/home/user/data.csv'
                }
            }
        });
        expect(withFallbackName).toHaveLength(1);
        expect(withFallbackName[0].path).toBeUndefined();
        expect(withFallbackName[0].name).toBe('Data preview');
        expect(withFallbackName[0].kind).toBe('csv');

        const hiddenMachinePath = parseNotebookInputsMetadata({
            'nuke-notebook': {
                version: 1,
                provenance: {
                    schemaVersion: 1,
                    recipeId: 'r',
                    origin: '/home/tahmid/run/statepoint.h5',
                    title: 'Token sk_live_secretvalue',
                    artifactKind: 'csv'
                }
            }
        });
        expect(hiddenMachinePath).toHaveLength(1);
        expect(hiddenMachinePath[0].origin).toBeUndefined();
        expect(hiddenMachinePath[0].title).toBeUndefined();
        expect(hiddenMachinePath[0].kind).toBe('csv');
        expect(hiddenMachinePath[0].name).toBe('Notebook input');
    });
});
