// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import markdownit from '@theia/core/shared/markdown-it';
import { describe, expect, it } from 'vitest';
import { prepareMarkdownImages } from './notebook-markdown-images';

function stockRendererOutput(source: string): string {
    const md = markdownit();
    // Theia's MarkdownRendererImpl replaces the text rule with raw token content
    // before passing the HTML string to DOMPurify.
    md.renderer.rules.text = (tokens, index) => tokens[index].content ?? '';
    const prepared = prepareMarkdownImages(source);
    return md.render(prepared.markdown);
}

describe('Markdown raw HTML and image neutralization review probes', () => {
    it('neutralizes raw HTML image/script tags before the stock Markdown renderer sees them', () => {
        const html = stockRendererOutput(
            'before <img src="https://evil.example/pixel.png"> <script>alert(1)</script> <svg onload="alert(2)"></svg> after'
        );
        expect(html).not.toMatch(/<img\b/i);
        expect(html).not.toMatch(/<script\b/i);
        expect(html).not.toMatch(/<svg\b/i);
    });

    it('keeps raw HTML inside fenced code literal and inert', () => {
        const html = stockRendererOutput('```html\n<img src="https://evil.example/pixel.png">\n```');
        expect(html).toContain('&lt;img');
        expect(html).not.toMatch(/<img\b/i);
    });

    it('still replaces Markdown image syntax with markers before rendering', () => {
        const prepared = prepareMarkdownImages('![plot](relative.png) and <img src="https://evil.example/x.png">');
        expect(prepared.fallback).toBe(false);
        expect(prepared.images).toHaveLength(1);
        expect(prepared.markdown).toContain(`${prepared.prefix}0End`);
        expect(prepared.markdown).not.toContain('relative.png');
    });
});
