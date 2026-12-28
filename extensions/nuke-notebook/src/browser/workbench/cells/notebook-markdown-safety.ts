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

/**
 * Raw-HTML neutralization shared by Workbench and Classic Markdown renderers.
 *
 * Theia's markdown-it text rule returns text-token content unescaped, so raw
 * `<` and decoded entities such as `&#60;` can become live markup before
 * DOMPurify runs. Replace angle brackets and ampersands with collision-free
 * plain-text markers before rendering, then restore them strictly as DOM text
 * nodes (plus ampersands in attributes) after the detached DOM is produced.
 * No markup is parsed from source.
 *
 * @module nuke-notebook/browser/workbench/cells
 */

export interface MarkdownHtmlGuard {
    readonly markdown: string;
    readonly lessThanMarker: string;
    readonly ampersandMarker: string;
}

function guardInlineSegment(segment: string, lessThanMarker: string): string {
    if (segment.length === 0) {
        return segment;
    }
    let result = '';
    let index = 0;
    while (index < segment.length) {
        const char = segment[index];
        if (char === '`') {
            let run = 1;
            while (index + run < segment.length && segment[index + run] === '`') {
                run += 1;
            }
            const delimiter = '`'.repeat(run);
            const close = segment.indexOf(delimiter, index + run);
            if (close > index + run) {
                // Inline code is escaped by markdown-it's code renderer; keep it literal.
                result += segment.slice(index, close + run);
                index = close + run;
                continue;
            }
            result += delimiter;
            index += run;
            continue;
        }
        if (char === '&') {
            const encodedLessThan = /^&(?:#0*60;?|#x0*3c;?|lt;?)/i.exec(segment.slice(index));
            if (encodedLessThan) {
                result += lessThanMarker;
                index += encodedLessThan[0].length;
                continue;
            }
            result += char;
        } else if (char === '<') {
            result += lessThanMarker;
        } else {
            result += char;
        }
        index += 1;
    }
    return result;
}

export function createMarkdownHtmlGuard(source: string): MarkdownHtmlGuard {
    let prefix = 'NukeNotebookHtmlGuard';
    while (source.includes(prefix)) {
        prefix += 'X';
    }
    const lessThanMarker = `${prefix}LessThanTokenEnd`;
    const ampersandMarker = `${prefix}AmpersandTokenEnd`;
    const lines = source.match(/[^\r\n]*(?:\r\n|\r|\n|$)/g) ?? [''];
    if (lines.length > 1 && lines[lines.length - 1] === '') {
        lines.pop();
    }
    let fence: { readonly char: string; readonly length: number } | undefined;
    let markdown = '';
    for (const line of lines) {
        const body = line.replace(/\r\n$|\r$|\n$/, '');
        const ending = line.slice(body.length);
        if (fence) {
            markdown += line;
            const closing = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(body);
            if (closing && closing[1][0] === fence.char && closing[1].length >= fence.length) {
                fence = undefined;
            }
            continue;
        }
        const opening = /^ {0,3}(`{3,}|~{3,})/.exec(body);
        if (opening && !(opening[1][0] === '`' && body.slice(opening[0].length).includes('`'))) {
            fence = { char: opening[1][0], length: opening[1].length };
            markdown += line;
            continue;
        }
        markdown += guardInlineSegment(body, lessThanMarker) + ending;
    }
    return { markdown, lessThanMarker, ampersandMarker };
}

/** Restore guarded characters strictly as text (and ampersands inside attributes). */
export function restoreMarkdownHtmlGuard(root: HTMLElement, guard: Pick<MarkdownHtmlGuard, 'lessThanMarker' | 'ampersandMarker'>): void {
    const doc = root.ownerDocument ?? document;
    const textWalker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
    const textNodes: Text[] = [];
    while (textWalker.nextNode()) {
        const node = textWalker.currentNode as Text;
        if (node.data.includes(guard.lessThanMarker) || node.data.includes(guard.ampersandMarker)) {
            textNodes.push(node);
        }
    }
    for (const node of textNodes) {
        node.data = node.data.split(guard.lessThanMarker).join('<').split(guard.ampersandMarker).join('&');
    }
    const elements = [root, ...Array.from(root.querySelectorAll('*'))];
    for (const element of elements) {
        for (const attribute of Array.from(element.attributes)) {
            if (!attribute.value.includes(guard.ampersandMarker) && !attribute.value.includes(guard.lessThanMarker)) {
                continue;
            }
            try {
                element.setAttribute(
                    attribute.name,
                    attribute.value.split(guard.lessThanMarker).join('<').split(guard.ampersandMarker).join('&')
                );
            } catch {
                // Invalid attribute names or values remain untouched.
            }
        }
    }
}
