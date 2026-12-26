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
    NOTEBOOK_ANALYSIS_REVIEW_LIMITS,
    NotebookAnalysisReviewSettlement,
    buildNotebookAnalysisReviewModel,
    isAllowedNotebookAnalysisReviewChoice
} from './notebook-analysis-review-model';

function preview(overrides: Record<string, unknown> = {}) {
    return {
        title: 'FESTIM results CSV: flux.csv',
        origin: 'FESTIM run CSV · flux.csv · 2 column(s), 3 data row(s)',
        recipeId: 'festim.output-csv',
        recipeVersion: '1.0.0',
        dependencies: ['matplotlib'],
        warnings: ['Values are shown in file order.'],
        cells: [
            { kind: 'markdown' as const, source: '# FESTIM Results CSV Analysis\n\n- Artifact: flux.csv' },
            { kind: 'code' as const, source: 'from pathlib import Path\nimport csv\nprint("k_eff_δ")' }
        ],
        ...overrides
    };
}

describe('notebook analysis review model', () => {
    it('maps destinations, anchors, roots and actions into an immutable presentation model', () => {
        const model = buildNotebookAnalysisReviewModel({
            preview: preview(),
            relativeArtifactPath: 'results/run/flux.csv',
            rootLabel: 'transport-lab',
            notebookLabel: 'study.ipynb',
            insertionLabel: 'Insert below the selected cell (2)',
            destinationLabel: 'Insert into study.ipynb below cell 2',
            interpreterLabel: 'Notebook interpreter',
            interpreter: 'nuke · Python 3.13',
            canInsert: true,
            canNew: true,
            insertLabel: 'Insert Below Selected Cell',
            newLabel: 'New Jupyter Notebook',
            cancelLabel: 'Cancel'
        });
        expect(model).toMatchObject({
            title: 'Review analysis',
            previewTitle: 'FESTIM results CSV: flux.csv',
            relativeArtifactPath: 'results/run/flux.csv',
            rootLabel: 'transport-lab',
            notebookLabel: 'study.ipynb',
            insertionLabel: 'Insert below the selected cell (2)',
            destinationLabel: 'Insert into study.ipynb below cell 2',
            interpreterLabel: 'Notebook interpreter',
            interpreter: 'nuke · Python 3.13',
            canInsert: true,
            canNew: true,
            cellCount: 2,
            dependencies: ['matplotlib'],
            warnings: ['Values are shown in file order.']
        });
        expect(model.cells).toEqual([
            {
                index: 0,
                kind: 'markdown',
                label: 'Cell 1',
                source: '# FESTIM Results CSV Analysis\n\n- Artifact: flux.csv',
                originalLength: 51,
                truncated: false,
                omitted: false
            },
            {
                index: 1,
                kind: 'code',
                label: 'Cell 2',
                source: 'from pathlib import Path\nimport csv\nprint("k_eff_δ")',
                originalLength: 52,
                truncated: false,
                omitted: false
            }
        ]);
        expect(Object.isFrozen(model)).toBe(true);
        expect(Object.isFrozen(model.cells)).toBe(true);
        expect(Object.isFrozen(model.cells[0])).toBe(true);
        expect(Object.isFrozen(model.warnings)).toBe(true);
        expect(Object.isFrozen(model.dependencies)).toBe(true);
    });

    it('keeps new-notebook destinations explicit and supplies safe fallbacks for blank fields', () => {
        const creating = buildNotebookAnalysisReviewModel({
            preview: preview({ warnings: [] }),
            relativeArtifactPath: 'results/run/flux.csv',
            notebookLabel: 'New Jupyter Notebook',
            insertionLabel: 'New untitled notebook',
            destinationLabel: 'Create a new untitled notebook',
            interpreterLabel: 'Suggested environment',
            interpreter: 'nuke',
            canInsert: false,
            canNew: true
        });
        expect(creating).toMatchObject({
            canInsert: false,
            canNew: true,
            notebookLabel: 'New Jupyter Notebook',
            insertionLabel: 'New untitled notebook',
            destinationLabel: 'Create a new untitled notebook',
            interpreterLabel: 'Suggested environment',
            rootLabel: 'Workspace',
            warnings: []
        });

        const blank = buildNotebookAnalysisReviewModel({
            preview: preview({ title: '   ', origin: '', recipeId: ' ', recipeVersion: '', dependencies: ['  '], warnings: [' '] }),
            relativeArtifactPath: ' ',
            rootLabel: ' ',
            notebookLabel: ' ',
            insertionLabel: ' ',
            destinationLabel: ' ',
            interpreterLabel: ' ',
            interpreter: ' ',
            canInsert: true,
            canNew: false
        });
        expect(blank).toMatchObject({
            previewTitle: 'Analysis preview',
            origin: 'Selected workspace artifact',
            recipeId: 'analysis',
            recipeVersion: '0.0.0',
            relativeArtifactPath: 'artifact',
            rootLabel: 'Workspace',
            notebookLabel: 'Untitled notebook',
            insertionLabel: 'Insert below the selected cell',
            destinationLabel: 'Insert into the current notebook',
            interpreterLabel: 'Notebook environment',
            interpreter: 'Not selected yet',
            dependencies: ['Unnamed dependency'],
            warnings: ['Review this warning.']
        });
    });

    it('truncates oversized cells and notes omitted cells without changing the original length', () => {
        const firstSource = 'a'.repeat(NOTEBOOK_ANALYSIS_REVIEW_LIMITS.maxCellChars + 100);
        const fullCells = Array.from({ length: 6 }, () => ({
            kind: 'markdown' as const,
            source: 'b'.repeat(NOTEBOOK_ANALYSIS_REVIEW_LIMITS.maxCellChars)
        }));
        const boundarySource = 'c'.repeat(5_000);
        const omittedSource = 'print("omitted")';
        const model = buildNotebookAnalysisReviewModel({
            preview: preview({
                cells: [
                    { kind: 'code', source: firstSource },
                    ...fullCells,
                    { kind: 'markdown', source: boundarySource },
                    { kind: 'code', source: omittedSource }
                ]
            }),
            relativeArtifactPath: 'run/flux.csv',
            canInsert: true,
            canNew: true
        });
        expect(model.cells).toHaveLength(9);
        expect(model.cells[0]).toMatchObject({
            truncated: true,
            omitted: false,
            originalLength: firstSource.length
        });
        expect(model.cells[0].source).toHaveLength(NOTEBOOK_ANALYSIS_REVIEW_LIMITS.maxCellChars);
        expect(model.cells[7]).toMatchObject({
            truncated: true,
            omitted: false,
            originalLength: boundarySource.length
        });
        expect(model.cells[7].source).toHaveLength(
            NOTEBOOK_ANALYSIS_REVIEW_LIMITS.maxTotalSourceChars - NOTEBOOK_ANALYSIS_REVIEW_LIMITS.maxCellChars * 7
        );
        expect(model.cells[8]).toMatchObject({
            truncated: true,
            omitted: true,
            source: '',
            originalLength: omittedSource.length
        });
        expect(model.cellCount).toBe(9);
    });

    it('bounds dependency and warning lists while preserving scientific names', () => {
        const longDependency = `δ-${'dependency'.repeat(40)}`;
        const longWarning = `long scientific name ${'σ'.repeat(700)}`;
        const model = buildNotebookAnalysisReviewModel({
            preview: preview({
                dependencies: Array.from({ length: NOTEBOOK_ANALYSIS_REVIEW_LIMITS.maxDependencies + 5 }, (_, index) =>
                    index === 0 ? longDependency : `dep-${index}`
                ),
                warnings: Array.from({ length: NOTEBOOK_ANALYSIS_REVIEW_LIMITS.maxWarnings + 5 }, (_, index) =>
                    index === 0 ? longWarning : `warning-${index}`
                )
            }),
            relativeArtifactPath: 'run/flux.csv',
            canInsert: true,
            canNew: true
        });
        expect(model.dependencies).toHaveLength(NOTEBOOK_ANALYSIS_REVIEW_LIMITS.maxDependencies);
        expect(model.warnings).toHaveLength(NOTEBOOK_ANALYSIS_REVIEW_LIMITS.maxWarnings);
        expect(model.dependencies[0]).toHaveLength(NOTEBOOK_ANALYSIS_REVIEW_LIMITS.maxDependencyChars);
        expect(model.dependencies[0].startsWith('δ-')).toBe(true);
        expect(model.dependencies[0].endsWith('...')).toBe(true);
        expect(model.warnings[0]).toHaveLength(NOTEBOOK_ANALYSIS_REVIEW_LIMITS.maxWarningChars);
        expect(model.warnings[0].startsWith('long scientific name σ')).toBe(true);
        expect(model.warnings[0].endsWith('...')).toBe(true);
    });

    it('accepts only offered destinations and settles one choice under double click or disposal', () => {
        const model = buildNotebookAnalysisReviewModel({
            preview: preview(),
            relativeArtifactPath: 'run/flux.csv',
            canInsert: false,
            canNew: true
        });
        expect(isAllowedNotebookAnalysisReviewChoice(model, 'cancel')).toBe(true);
        expect(isAllowedNotebookAnalysisReviewChoice(model, 'new')).toBe(true);
        expect(isAllowedNotebookAnalysisReviewChoice(model, 'insert')).toBe(false);
        expect(isAllowedNotebookAnalysisReviewChoice(model, 'other')).toBe(false);

        const settlement = new NotebookAnalysisReviewSettlement(model);
        expect(settlement.isSettled).toBe(false);
        expect(settlement.choose('insert')).toBe('cancel');
        expect(settlement.isSettled).toBe(true);
        expect(settlement.choose('new')).toBeUndefined();
        expect(settlement.cancel()).toBeUndefined();

        const doubleClick = new NotebookAnalysisReviewSettlement(model);
        expect(doubleClick.choose('new')).toBe('new');
        expect(doubleClick.choose('new')).toBeUndefined();
        expect(doubleClick.dispose()).toBeUndefined();

        const disposed = new NotebookAnalysisReviewSettlement(model);
        expect(disposed.dispose()).toBe('cancel');
        expect(disposed.choose('cancel')).toBeUndefined();
        expect(disposed.isSettled).toBe(true);
    });
});
