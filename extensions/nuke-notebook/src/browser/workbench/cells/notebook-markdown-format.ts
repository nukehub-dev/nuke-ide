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

export const markdownTools = [
    ['heading', 'Heading', 'text-size'],
    ['bold', 'Bold', 'bold'],
    ['italic', 'Italic', 'italic'],
    ['code', 'Inline code', 'code'],
    ['equation', 'Equation', ''],
    ['link', 'Link', 'link'],
    ['quote', 'Quote', 'quote'],
    ['bullet', 'Bulleted list', 'list-unordered'],
    ['number', 'Numbered list', 'list-ordered'],
    ['rule', 'Horizontal rule', 'horizontal-rule']
] as const;
export type MarkdownTool = (typeof markdownTools)[number][0];

/** Image tool metadata; its insertion flow opens the image review dialog instead of wrapping selection text. */
export const markdownImageTool = ['image', 'Image', 'file-media'] as const;

export function formatMarkdown(tool: MarkdownTool, value: string): { text: string; start: number; end: number } {
    const pair = {
        bold: ['**', '**', 'bold text'],
        italic: ['*', '*', 'italic text'],
        code: ['`', '`', 'code'],
        equation: ['$', '$', 'E=mc^2'],
        link: ['[', '](https://)', 'link text']
    };
    if (tool === 'bold' || tool === 'italic' || tool === 'code' || tool === 'link' || tool === 'equation') {
        const [left, right, sample] = pair[tool];
        const inner = value || sample;
        const text = left + inner + right;
        if (tool === 'link' && value) return { text, start: left.length + value.length + 2, end: text.length - 1 };
        return { text, start: left.length, end: left.length + inner.length };
    }
    if (tool === 'rule') {
        const text = value + '\n\n---\n\n';
        return { text, start: text.length, end: text.length };
    }
    const prefix = tool === 'heading' ? '## ' : tool === 'bullet' ? '- ' : tool === 'quote' ? '> ' : '1. ';
    const text = (value || (tool === 'heading' ? 'Heading' : 'Text'))
        .split('\n')
        .map((line, i) => (tool === 'number' ? `${i + 1}. ` : prefix) + line)
        .join('\n');
    return { text, start: prefix.length, end: text.length };
}
