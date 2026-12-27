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
 * Safe plain-text alternative extraction for copying from any output bundle,
 * including graphics. Pure and free of Theia UI imports so inline output
 * components can keep an accessible Copy Text action without loading the
 * Results dock dependency graph.
 *
 * @module nuke-notebook/browser/results
 */

import { classifyOutputMime } from '../../common/notebook-trust-policy';
import { ERROR_MIME, STDERR_MIME, STDOUT_MIME } from '../../common/nuke-notebook-protocol';

export interface CopyTextResult {
    readonly text: string;
    readonly mime: string;
    readonly truncated: boolean;
    readonly byteLength: number;
}

interface CopyTextBundleLike {
    readonly items: readonly { readonly mime: string; readonly data: string; readonly encoding: 'utf8' | 'base64' }[];
}

function utf8ByteLength(text: string): number {
    let bytes = 0;
    for (let index = 0; index < text.length; index += 1) {
        const code = text.charCodeAt(index);
        if (code < 0x80) {
            bytes += 1;
        } else if (code < 0x800) {
            bytes += 2;
        } else if (code >= 0xd800 && code <= 0xdbff) {
            const next = index + 1 < text.length ? text.charCodeAt(index + 1) : 0;
            if (next >= 0xdc00 && next <= 0xdfff) {
                bytes += 4;
                index += 1;
            } else {
                bytes += 3;
            }
        } else {
            bytes += 3;
        }
    }
    return bytes;
}

function trimPreviewText(text: string, maxBytes: number): { text: string; truncated: boolean; byteLength: number } {
    const fullBytes = utf8ByteLength(text);
    if (fullBytes <= maxBytes) {
        return { text, truncated: false, byteLength: fullBytes };
    }
    const marker = '\n… [text shortened by results viewer]';
    const budget = Math.max(0, maxBytes - utf8ByteLength(marker));
    let bytes = 0;
    let cut = 0;
    for (let index = 0; index < text.length; index += 1) {
        const code = text.charCodeAt(index);
        let width = 1;
        if (code >= 0xd800 && code <= 0xdbff) {
            width = 2;
        } else if (code >= 0x800) {
            width = 3;
        } else if (code >= 0x80) {
            width = 2;
        }
        if (bytes + width > budget) {
            break;
        }
        bytes += width;
        cut = index + (width === 2 ? 2 : 1);
    }
    return { text: `${text.slice(0, cut)}${marker}`, truncated: true, byteLength: fullBytes };
}

/** Extract copyable safe text from a canonical bundle (text/plain preview or stream MIME). */
export function extractCopyTextFromBundle(bundle: CopyTextBundleLike, maxBytes = 64 * 1024): CopyTextResult | undefined {
    const items = Array.isArray(bundle?.items) ? [...bundle.items] : [];
    const ordered = items.sort((left, right) => {
        const rank = (mime: string): number => {
            if (mime === 'text/plain') {
                return 0;
            }
            if (
                mime === STDOUT_MIME ||
                mime === STDOUT_MIME.replace('application/vnd.code.notebook.', 'application/vnd.jupyter.') ||
                mime === 'application/vnd.jupyter.stdout'
            ) {
                return 1;
            }
            if (mime === STDERR_MIME || mime === 'application/vnd.jupyter.stderr') {
                return 2;
            }
            if (mime === ERROR_MIME || mime === 'application/vnd.jupyter.error') {
                return 3;
            }
            return 99;
        };
        return rank(left.mime) - rank(right.mime);
    });
    const item = ordered.find((candidate) => {
        const classification = classifyOutputMime(candidate.mime);
        return (
            classification.kind === 'text' ||
            candidate.mime === STDOUT_MIME ||
            candidate.mime === STDERR_MIME ||
            candidate.mime === ERROR_MIME
        );
    });
    if (!item || item.encoding !== 'utf8') {
        return undefined;
    }
    const preview = trimPreviewText(item.data, maxBytes);
    return {
        text: preview.text,
        mime: item.mime,
        truncated: preview.truncated,
        byteLength: preview.byteLength
    };
}
