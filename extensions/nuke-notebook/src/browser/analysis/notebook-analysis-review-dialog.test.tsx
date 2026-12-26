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

import * as React from '@theia/core/shared/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@theia/core/lib/browser/widgets/widget', () => ({
    codicon: (name: string) => `codicon codicon-${name}`
}));
vi.mock('@theia/workspace/lib/browser', () => ({ WorkspaceService: class WorkspaceService {} }));
vi.mock('@theia/core/lib/browser', () => ({ FrontendApplicationContribution: class FrontendApplicationContribution {} }));
vi.mock('nuke-essentials/lib/theme/browser/components', async () => {
    const dialog = await import('nuke-essentials/lib/theme/browser/components/nuke-dialog');
    const tooltip = await import('nuke-essentials/lib/theme/browser/components/tooltip');
    return { NukeDialog: dialog.NukeDialog, Tooltip: tooltip.Tooltip };
});

import { NotebookAnalysisReviewDialogView } from './notebook-analysis-review-dialog';
import { NOTEBOOK_ANALYSIS_REVIEW_LIMITS, buildNotebookAnalysisReviewModel } from './notebook-analysis-review-model';

function makeModel(overrides: Record<string, unknown> = {}) {
    return buildNotebookAnalysisReviewModel({
        preview: {
            title: 'OpenFOAM monitored series: monitor.csv',
            origin: 'OpenFOAM monitored series (CSV) · monitor.csv · 3 column(s), 3 row(s)',
            recipeId: 'openfoam.monitor-series',
            recipeVersion: '1.0.0',
            dependencies: ['matplotlib'],
            warnings: ['CSV monitor artifacts carry column names only; variable, region, units and convergence context are not inferred.'],
            cells: [
                { kind: 'markdown', source: '# OpenFOAM Monitored Series Review\n\n- Artifact: monitor.csv' },
                {
                    kind: 'code',
                    source: 'from pathlib import Path\nimport csv\n\nSERIES_PATH = Path("../results/run-with-a-very-long-scientific-name-δ/σ_monitor.csv")\nprint("line preserved")'
                }
            ]
        },
        relativeArtifactPath: 'results/run-with-a-very-long-scientific-name-δ/σ_monitor.csv',
        rootLabel: 'transport-lab',
        notebookLabel: 'study.ipynb',
        insertionLabel: 'Insert below the selected cell (2)',
        destinationLabel: 'Insert into study.ipynb below cell 2',
        interpreterLabel: 'Notebook interpreter',
        interpreter: 'nuke · Python 3.13',
        canInsert: true,
        canNew: true,
        ...overrides
    });
}

describe('notebook analysis review dialog view', () => {
    it('renders an accessible bounded review with relative paths, facts, warnings and generated cells', () => {
        const model = makeModel();
        const html = renderToStaticMarkup(<NotebookAnalysisReviewDialogView model={model} onChoose={() => undefined} />);
        expect(html).toContain('role="dialog"');
        expect(html).toContain('aria-modal="true"');
        expect(html).toContain('Review analysis');
        expect(html).toContain('OpenFOAM monitored series: monitor.csv');
        expect(html).toContain('openfoam.monitor-series v1.0.0');
        expect(html).toContain('results/run-with-a-very-long-scientific-name-δ/σ_monitor.csv');
        expect(html).toContain('transport-lab');
        expect(html).toContain('study.ipynb');
        expect(html).toContain('Insert below the selected cell (2)');
        expect(html).toContain('Insert into study.ipynb below cell 2');
        expect(html).toContain('nuke · Python 3.13');
        expect(html).toContain('Expected dependencies');
        expect(html).toContain('matplotlib');
        expect(html).toContain('Warnings');
        expect(html).toContain('CSV monitor artifacts carry column names only');
        expect(html).toContain('Generated cells');
        expect(html).toContain('<details');
        expect(html).toContain('Markdown');
        expect(html).toContain('Cell 1');
        expect(html).toContain('Python');
        expect(html).toContain('Cell 2');
        expect(html).toContain('SERIES_PATH = Path');
        expect(html).toContain('from pathlib import Path\nimport csv');
        expect(html).toContain('Nothing has been inserted, executed, installed or launched yet.');
        expect(html).toContain('aria-label="Copy relative artifact path"');
        expect(html).not.toContain('/workspace');
        expect(html).not.toContain('title=');
        const cancelIndex = html.indexOf('notebook-analysis-review-cancel');
        const newIndex = html.indexOf('notebook-analysis-review-new');
        const insertIndex = html.indexOf('notebook-analysis-review-insert');
        expect(cancelIndex).toBeGreaterThanOrEqual(0);
        expect(newIndex).toBeGreaterThan(cancelIndex);
        expect(insertIndex).toBeGreaterThan(newIndex);
        expect(html).toContain('data-nuke-dialog-initial-focus');
    });

    it('escapes generated source and renders note text without executing HTML', () => {
        const source = '<script>alert("x")</script>\n<img src=x onerror=alert(1)> & "quoted"';
        const base = makeModel();
        const preview = {
            title: base.previewTitle,
            origin: base.origin,
            recipeId: base.recipeId,
            recipeVersion: base.recipeVersion,
            dependencies: base.dependencies,
            warnings: base.warnings,
            cells: [{ kind: 'code' as const, source }]
        };
        const html = renderToStaticMarkup(<NotebookAnalysisReviewDialogView model={makeModel({ preview })} onChoose={() => undefined} />);
        expect(html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
        expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
        expect(html).not.toContain('<script>alert(');
        expect(html).not.toContain('<img src=x');
    });

    it('renders only permitted destination actions and keeps Cancel available', () => {
        const htmlFor = (canInsert: boolean, canNew: boolean) =>
            renderToStaticMarkup(<NotebookAnalysisReviewDialogView model={makeModel({ canInsert, canNew })} onChoose={() => undefined} />);
        const insertOnly = htmlFor(true, false);
        expect(insertOnly).toContain('notebook-analysis-review-cancel');
        expect(insertOnly).toContain('notebook-analysis-review-insert');
        expect(insertOnly).not.toContain('notebook-analysis-review-new');
        expect(insertOnly).toContain('Insert Below Selected Cell');

        const newOnly = htmlFor(false, true);
        expect(newOnly).toContain('notebook-analysis-review-cancel');
        expect(newOnly).not.toContain('notebook-analysis-review-insert');
        expect(newOnly).toContain('notebook-analysis-review-new');
        expect(newOnly).toContain('New Jupyter Notebook');

        const cancelOnly = htmlFor(false, false);
        expect(cancelOnly).toContain('notebook-analysis-review-cancel');
        expect(cancelOnly).not.toContain('notebook-analysis-review-insert');
        expect(cancelOnly).not.toContain('notebook-analysis-review-new');
    });

    it('shows explicit truncation notes for capped preview cells', () => {
        const longSource = 'x'.repeat(NOTEBOOK_ANALYSIS_REVIEW_LIMITS.maxCellChars + 20);
        const base = makeModel();
        const preview = {
            title: base.previewTitle,
            origin: base.origin,
            recipeId: base.recipeId,
            recipeVersion: base.recipeVersion,
            dependencies: base.dependencies,
            warnings: base.warnings,
            cells: [
                { kind: 'code' as const, source: longSource },
                ...Array.from({ length: 6 }, () => ({
                    kind: 'markdown' as const,
                    source: 'y'.repeat(NOTEBOOK_ANALYSIS_REVIEW_LIMITS.maxCellChars)
                })),
                { kind: 'code' as const, source: 'z'.repeat(5_000) },
                { kind: 'code' as const, source: 'print("omitted")' }
            ]
        };
        const model = makeModel({ preview });
        const html = renderToStaticMarkup(<NotebookAnalysisReviewDialogView model={model} onChoose={() => undefined} />);
        expect(html).toContain('Showing first 8000 of 8020 characters.');
        expect(html).toContain('Insertion still uses the complete validated cell source.');
        expect(html).toContain('Source preview omitted (16 characters).');
        expect(html).toContain('source omitted');
        expect(html).toContain('truncated');
    });
});
