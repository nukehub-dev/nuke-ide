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

import {
    classifyOutputMime,
    NOTEBOOK_OUTPUT_TRUST_LIMITS,
    selectSafeOutputProjection,
    truncateUtf8Preview
} from '../../common/notebook-trust-policy';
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

const COPY_PRIORITY = ['text/plain', STDOUT_MIME, STDERR_MIME, ERROR_MIME];

/** Use the same passive, bounded preview as the renderer, even for a graphic's text alternative. */
export function extractCopyTextFromBundle(
    bundle: CopyTextBundleLike,
    maxBytes: number = NOTEBOOK_OUTPUT_TRUST_LIMITS.maxTextPreviewBytes
): CopyTextResult | undefined {
    const items = [];
    for (const item of bundle.items) {
        const classification = classifyOutputMime(item.mime);
        if (item.encoding === 'utf8' && classification.kind === 'text') {
            items.push({ ...item, mime: classification.mime });
        }
    }
    if (!items.length) {
        return undefined;
    }
    items.sort((left, right) => COPY_PRIORITY.indexOf(left.mime) - COPY_PRIORITY.indexOf(right.mime));
    const projection = selectSafeOutputProjection({ items }, { workspaceTrusted: false });
    if (projection.kind !== 'text') {
        return undefined;
    }
    const truncated = projection.displayTruncated || projection.previewByteLength > maxBytes;
    let text = projection.text;
    if (truncated) {
        const marker = truncateUtf8Preview('\n… [text shortened by results viewer]', maxBytes);
        text = truncateUtf8Preview(text, maxBytes - marker.previewByteLength).text + marker.text;
    }
    return { text, mime: projection.mime, truncated, byteLength: projection.byteLength };
}
