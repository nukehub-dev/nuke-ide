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

import { describe, it, expect } from 'vitest';
import { formatMarkdown, markdownImageTool } from './notebook-markdown-format';

describe('Markdown toolbar edits', () => {
    it('selects placeholder text or a link destination and preserves Unicode', () => {
        for (const tool of ['bold', 'italic', 'code', 'link'] as const) {
            const { text, start, end } = formatMarkdown(tool, '');
            expect(text.slice(start, end)).toMatch(/^(bold text|italic text|code|link text)$/);
        }
        const { text, start, end } = formatMarkdown('link', '📈 Data');
        expect(text).toBe('[📈 Data](https://)');
        expect(text.slice(start, end)).toBe('https://');
    });
    it('selects an editable equation sample or wraps existing TeX', () => {
        const { text, start, end } = formatMarkdown('equation', '');
        expect(text.slice(start, end)).toBe('E=mc^2');
        expect(formatMarkdown('equation', 'x^2').text).toBe('$x^2$');
    });
    it('exposes Image toolbar metadata beside Link', () => {
        expect(markdownImageTool).toEqual(['image', 'Image', 'file-media']);
    });
    it('formats entire lines and preserves selected text when inserting a rule', () => {
        expect(formatMarkdown('heading', 'Study').text).toBe('## Study');
        expect(formatMarkdown('number', 'A\nB').text).toBe('1. A\n2. B');
        expect(formatMarkdown('bullet', 'A\nB').text).toBe('- A\n- B');
        expect(formatMarkdown('quote', 'A\nB').text).toBe('> A\n> B');
        expect(formatMarkdown('rule', 'Study').text).toBe('Study\n\n---\n\n');
    });
});
