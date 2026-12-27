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

vi.mock('nuke-essentials/lib/theme/browser/components', async () => {
    const dialog = await import('nuke-essentials/lib/theme/browser/components/nuke-dialog');
    const tooltip = await import('nuke-essentials/lib/theme/browser/components/tooltip');
    return { NukeDialog: dialog.NukeDialog, Tooltip: tooltip.Tooltip };
});

import { NotebookMarkdownImageReviewDialog, type MarkdownImageReviewInput } from './notebook-markdown-image-dialog';

function makeModel(overrides: Partial<MarkdownImageReviewInput> = {}): MarkdownImageReviewInput {
    return {
        filename: 'plot.png',
        suggestedAlt: 'plot',
        width: 640,
        height: 480,
        byteLength: 1536,
        mime: 'image/png',
        base64: 'iVBORw0KGgo=',
        canLink: false,
        linkExplanation:
            'This notebook is untitled. It can embed a copy, but creating a stable relative link requires saving the notebook first.',
        sourceKind: 'picker',
        ...overrides
    };
}

describe('Markdown image review dialog', () => {
    it('shows an accessible compact review with embed default, suggested alt, dimensions, size and no link for untitled documents', () => {
        const html = renderToStaticMarkup(<NotebookMarkdownImageReviewDialog model={makeModel()} onChoose={() => undefined} />);
        expect(html).toContain('role="dialog"');
        expect(html).toContain('aria-modal="true"');
        expect(html).toContain('Insert image');
        expect(html).toContain('plot.png');
        expect(html).toContain('640 × 480 px');
        expect(html).toContain('1.5 KiB (1536 bytes)');
        expect(html).toContain('Alt text');
        expect(html).toContain('value="plot"');
        expect(html).toContain('Embed a copy');
        expect(html).toContain('checked=""');
        expect(html).not.toContain('Link workspace file');
        expect(html).toContain('This notebook is untitled');
        expect(html).toContain('stable relative link');
        expect(html).toContain('>Cancel<');
        expect(html).toContain('>Insert<');
        expect(html).toContain('data-nuke-dialog-initial-focus');
        expect(html).not.toContain('title=');
        expect(html).toContain('src="data:image/png;base64,iVBORw0KGgo="');
    });

    it('offers Link workspace file only when the workspace link is safe and shows its relative destination', () => {
        const html = renderToStaticMarkup(
            <NotebookMarkdownImageReviewDialog
                model={makeModel({
                    canLink: true,
                    linkDestination: '../figures/plot.png',
                    linkExplanation: 'Links stay inside the notebook workspace folder.',
                    sourceKind: 'picker'
                })}
                onChoose={() => undefined}
            />
        );
        expect(html).toContain('Link workspace file');
        expect(html).toContain('../figures/plot.png');
        expect(html).toContain('Links stay inside the notebook workspace folder.');
        const embedIndex = html.indexOf('Embed a copy');
        const linkIndex = html.indexOf('Link workspace file');
        expect(embedIndex).toBeGreaterThanOrEqual(0);
        expect(linkIndex).toBeGreaterThan(embedIndex);
    });

    it('explains pasted and dropped images are embed-only copies', () => {
        const html = renderToStaticMarkup(
            <NotebookMarkdownImageReviewDialog
                model={makeModel({
                    canLink: false,
                    linkExplanation: 'Pasted images are embedded as copies. Use Image to link a saved workspace file.',
                    sourceKind: 'paste'
                })}
                onChoose={() => undefined}
            />
        );
        expect(html).not.toContain('Link workspace file');
        expect(html).toContain('Pasted images are embedded as copies');
    });
});
