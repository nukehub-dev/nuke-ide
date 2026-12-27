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

import type { MarkdownRenderer } from '@theia/core/lib/browser/markdown-rendering/markdown-renderer';
import { render } from 'katex';
import 'katex/dist/katex.min.css';

interface Equation {
    source: string;
    tex: string;
    displayMode: boolean;
}

// Protect TeX from Markdown emphasis, escaping and line folding. Only substitute
// inside text nodes of the rendered result, never in a link, attribute or code.
const marker = 'NukeNotebookMathToken';
const token = /NukeNotebookMathToken(\d+)End/g;

export function collectEquations(source: string): { markdown: string; equations: Equation[] } | undefined {
    if (!source.includes('$') || source.length > 65536 || source.includes(marker)) return;
    const equations: Equation[] = [];
    let markdown = '',
        copied = 0,
        code = '',
        fence = '';
    const scan = /^ {0,3}(`{3,}|~{3,})[^\n]*|\\[^\n]|`+|\$+/gm;
    let match: RegExpExecArray | null;
    while ((match = scan.exec(source)) && equations.length < 48) {
        const delimiter = match[0];
        if (match[1]) {
            if (!fence) fence = match[1];
            else if (delimiter.trim().startsWith(fence) && delimiter.trim() === match[1]) fence = '';
            code = '';
            continue;
        }
        if (fence) continue;
        if (delimiter.startsWith('`')) {
            if (!code) code = delimiter;
            else if (code === delimiter) code = '';
            continue;
        }
        if (code || (delimiter !== '$' && delimiter !== '$$')) continue;
        const start = scan.lastIndex;
        const displayMode = delimiter === '$$';
        if (!displayMode && /\s/.test(source[start] ?? '')) continue;
        const limit = Math.min(start + 2048, source.length - delimiter.length);
        let end = start;
        for (; end <= limit; end++) {
            const char = source[end];
            if (char === '\\') {
                end++;
                continue;
            }
            if (char === '`' || (!displayMode && char === '\n')) break;
            if (char === '$') break;
        }
        if (end <= start || end > limit || !source.startsWith(delimiter, end)) continue;
        if (!displayMode && (/\s/.test(source[end - 1]) || /[\d$]/.test(source[end + 1] ?? ''))) continue;
        const tex = source.slice(start, end).trim();
        if (!tex) continue;
        scan.lastIndex = end + delimiter.length;
        markdown += source.slice(copied, match.index) + marker + equations.length + 'End';
        copied = scan.lastIndex;
        equations.push({ source: source.slice(match.index, copied), tex, displayMode });
    }
    return equations.length ? { markdown: markdown + source.slice(copied), equations } : undefined;
}

/** Use the same local, passive typesetting for read mode and live editing. */
export function withNotebookMath(renderer: MarkdownRenderer): MarkdownRenderer {
    return {
        render(markdown, options, outElement) {
            const prepared = collectEquations(markdown.value);
            if (!prepared) return renderer.render(markdown, options, outElement);
            const result = renderer.render({ ...markdown, value: prepared.markdown }, options, outElement);
            const walker = document.createTreeWalker(result.element, NodeFilter.SHOW_TEXT);
            const nodes: Text[] = [];
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                if (node.textContent?.includes(marker)) nodes.push(node as Text);
            }
            const matches = nodes.flatMap((node) => Array.from(node.data.matchAll(token)));
            // If Markdown consumed a token as part of a URL or another non-text
            // construct, retain the original cell without exposing placeholders.
            if (matches.length !== prepared.equations.length || matches.some((match, i) => Number(match[1]) !== i)) {
                result.dispose();
                return renderer.render(markdown, options, outElement);
            }
            for (const node of nodes) {
                const fragment = document.createDocumentFragment();
                let offset = 0;
                for (const match of node.data.matchAll(token)) {
                    const eq = prepared.equations[Number(match[1])];
                    fragment.append(node.data.slice(offset, match.index));
                    const element = document.createElement('span');
                    element.className = eq.displayMode ? 'nuke-md-equation-block' : 'nuke-md-equation-inline';
                    if (node.parentElement?.closest('code,pre,a')) fragment.append(eq.source);
                    else {
                        try {
                            render(eq.tex, element, {
                                displayMode: eq.displayMode,
                                trust: false,
                                throwOnError: true,
                                maxExpand: 200,
                                maxSize: 16,
                                strict: 'ignore'
                            });
                            fragment.append(element);
                        } catch {
                            // Incomplete input and unsupported macros remain editable literal text.
                            fragment.append(eq.source);
                        }
                    }
                    offset = match.index + match[0].length;
                }
                fragment.append(node.data.slice(offset));
                node.replaceWith(fragment);
            }
            return result;
        }
    };
}
