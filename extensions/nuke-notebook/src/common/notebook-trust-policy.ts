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
 * Passive, host-owned projection policy for notebook outputs.
 *
 * This module has no DOM, network or Theia UI dependencies. Callers pass a
 * raw output bundle and receive a bounded discriminated projection. Active
 * HTML/SVG/script payloads, widgets and unknown MIME types never reach a
 * renderer raw; display truncation is tracked separately from execution-layer
 * output limiting.
 *
 * @module nuke-notebook/common
 */

import { ERROR_MIME, NOTEBOOK_LIMITS, STDERR_MIME, STDOUT_MIME } from './nuke-notebook-protocol';
import { formatNotebookOutputText } from './notebook-output-text';

export const NOTEBOOK_OUTPUT_TRUST_LIMITS = {
    maxItemBytes: NOTEBOOK_LIMITS.maxRichItemBytes,
    maxTextPreviewBytes: 64 * 1024,
    maxImagePixels: 16 * 1024 * 1024,
    maxJsonDepth: 20,
    maxJsonNodes: 10_000
} as const;

export type OutputEncoding = 'utf8' | 'base64';

export interface NotebookOutputTrustItem {
    readonly mime: string;
    readonly data: string;
    readonly encoding?: OutputEncoding;
    readonly metadata?: Record<string, unknown>;
}

export interface NotebookOutputTrustBundle {
    readonly items: readonly NotebookOutputTrustItem[];
    readonly metadata?: Record<string, unknown>;
    readonly outputType?: string;
}

export interface OutputTrustOptions {
    readonly workspaceTrusted: boolean;
    /** Accepted for callers; a gesture never activates active markup or widgets. */
    readonly trustedUserGesture?: boolean;
}

export interface SafeOutputProjectionBase {
    readonly displayTruncated: boolean;
    readonly outputLimited: boolean;
}

export interface SafeTextOutputProjection extends SafeOutputProjectionBase {
    readonly kind: 'text';
    readonly mime: string;
    readonly text: string;
    readonly byteLength: number;
    readonly previewByteLength: number;
}

export interface SafeMarkdownOutputProjection extends SafeOutputProjectionBase {
    readonly kind: 'markdown';
    readonly mime: 'text/markdown';
    readonly text: string;
    readonly byteLength: number;
    readonly previewByteLength: number;
    readonly inert: true;
    readonly allowHtml: false;
    readonly allowLinks: false;
    readonly allowImages: false;
}

export interface SafeJsonOutputProjection extends SafeOutputProjectionBase {
    readonly kind: 'json';
    readonly mime: 'application/json';
    readonly text: string;
    readonly byteLength: number;
    readonly previewByteLength: number;
}

export interface SafeImageOutputProjection extends SafeOutputProjectionBase {
    readonly kind: 'image';
    readonly mime: 'image/png' | 'image/jpeg';
    readonly data: string;
    readonly encoding: 'base64';
    readonly byteLength: number;
    readonly width: number;
    readonly height: number;
    readonly pixels: number;
}

export type OutputPlaceholderReason = 'unsafeMime' | 'untrusted' | 'unsupported' | 'oversized' | 'invalid' | 'bounds';

export interface SafePlaceholderOutputProjection extends SafeOutputProjectionBase {
    readonly kind: 'placeholder';
    readonly mime: string;
    readonly byteLength?: number;
    readonly reason: OutputPlaceholderReason;
    readonly message: string;
}

export type SafeOutputProjection =
    | SafeTextOutputProjection
    | SafeMarkdownOutputProjection
    | SafeJsonOutputProjection
    | SafeImageOutputProjection
    | SafePlaceholderOutputProjection;

export type OutputMimeKind = 'text' | 'json' | 'image' | 'markdown' | 'active' | 'widget' | 'unknown';

export interface OutputMimeClassification {
    readonly kind: OutputMimeKind;
    readonly mime: string;
    readonly normalizedMime: string;
    readonly valid: boolean;
    readonly active: boolean;
}

export interface OutputSupportDescription {
    readonly mime: string;
    readonly normalizedMime: string;
    readonly kind: OutputMimeKind;
    readonly supported: boolean;
    readonly requiresTrust: boolean;
    readonly active: boolean;
    readonly mode: 'text' | 'markdown' | 'json' | 'image' | 'placeholder';
    readonly reason?: OutputPlaceholderReason;
    readonly description: string;
}

const MIME_PATTERN = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/;

const MIME_ALIASES: Record<string, string> = {
    'application/vnd.jupyter.stdout': STDOUT_MIME,
    'application/vnd.jupyter.stderr': STDERR_MIME,
    'application/vnd.jupyter.error': ERROR_MIME
};

const ACTIVE_MIME_TYPES = new Set([
    'text/html',
    'application/xhtml+xml',
    'image/svg+xml',
    'application/javascript',
    'text/javascript',
    'application/ecmascript',
    'text/ecmascript',
    'application/x-javascript',
    'text/vbscript',
    'application/x-shockwave-flash'
]);

const SAFE_TEXT_MIME_TYPES = new Set(['text/plain', STDOUT_MIME, STDERR_MIME, ERROR_MIME]);
const WIDGET_MIME = 'application/vnd.jupyter.widget-view+json';
const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_LOOKUP = (() => {
    const table = new Int16Array(128).fill(-1);
    for (let index = 0; index < BASE64_ALPHABET.length; index += 1) {
        table[BASE64_ALPHABET.charCodeAt(index)] = index;
    }
    return table;
})();

function sanitizeMimeLabel(mime: unknown): string {
    const raw = typeof mime === 'string' ? mime : '';
    const cleaned = raw
        .trim()
        .replace(/[\u0000-\u001f\u007f]/g, '')
        .slice(0, 120);
    return cleaned.length > 0 ? cleaned : 'unknown';
}

/** Classify a MIME type without trusting its payload. */
export function classifyOutputMime(mime: string): OutputMimeClassification {
    const raw = typeof mime === 'string' ? mime : '';
    const base = raw.trim().split(';', 1)[0].trim().toLowerCase();
    const valid = base.length > 0 && base.length <= 255 && MIME_PATTERN.test(base);
    if (!valid) {
        const label = sanitizeMimeLabel(raw);
        return { kind: 'unknown', mime: label, normalizedMime: label, valid: false, active: false };
    }
    const normalized = MIME_ALIASES[base] ?? base;
    if (SAFE_TEXT_MIME_TYPES.has(normalized)) {
        return { kind: 'text', mime: normalized, normalizedMime: normalized, valid: true, active: false };
    }
    if (normalized === 'application/json') {
        return { kind: 'json', mime: normalized, normalizedMime: normalized, valid: true, active: false };
    }
    if (normalized === 'text/markdown') {
        return { kind: 'markdown', mime: normalized, normalizedMime: normalized, valid: true, active: false };
    }
    if (normalized === 'image/png' || normalized === 'image/jpeg') {
        return { kind: 'image', mime: normalized, normalizedMime: normalized, valid: true, active: false };
    }
    if (normalized === WIDGET_MIME) {
        return { kind: 'widget', mime: normalized, normalizedMime: normalized, valid: true, active: true };
    }
    if (ACTIVE_MIME_TYPES.has(normalized)) {
        return { kind: 'active', mime: normalized, normalizedMime: normalized, valid: true, active: true };
    }
    return { kind: 'unknown', mime: normalized, normalizedMime: normalized, valid: true, active: false };
}

/** True when the MIME type may be auto-rendered passively under the given trust policy. */
export function isSafeToAutoRender(mime: string, options?: { readonly workspaceTrusted?: boolean }): boolean {
    const classification = classifyOutputMime(mime);
    const trusted = options?.workspaceTrusted === true;
    if (classification.kind === 'text' || classification.kind === 'image') {
        return true;
    }
    if (classification.kind === 'json' || classification.kind === 'markdown') {
        return trusted;
    }
    return false;
}

/** Human-readable support description for docs, status surfaces and diagnostics. */
export function describeOutputSupport(mime: string, options?: { readonly workspaceTrusted?: boolean }): OutputSupportDescription {
    const classification = classifyOutputMime(mime);
    const trusted = options?.workspaceTrusted === true;
    const requiresTrust = classification.kind === 'json' || classification.kind === 'markdown';
    const supported = isSafeToAutoRender(mime, { workspaceTrusted: trusted });
    let reason: OutputPlaceholderReason | undefined;
    let description: string;
    switch (classification.kind) {
        case 'text':
            description = 'Plain text, stdout, stderr and traceback output is rendered as passive text.';
            break;
        case 'image':
            description = 'PNG/JPEG output is decoded and rendered only within byte and pixel bounds.';
            break;
        case 'json':
            if (trusted) {
                description = 'JSON output is parsed and rendered as bounded passive JSON.';
            } else {
                reason = 'untrusted';
                description = 'JSON output is inert in an untrusted workspace.';
            }
            break;
        case 'markdown':
            if (trusted) {
                description = 'Markdown is projected as passive, link-free text without active HTML.';
            } else {
                reason = 'untrusted';
                description = 'Markdown output is inert in an untrusted workspace.';
            }
            break;
        case 'widget':
            reason = 'unsafeMime';
            description = 'Interactive widget output is never rendered; a safe fallback or placeholder is shown.';
            break;
        case 'active':
            reason = 'unsafeMime';
            description = 'Active HTML, SVG and script output is never rendered.';
            break;
        default:
            reason = 'unsupported';
            description = 'Unknown MIME output stays preserved in the notebook but is not displayed raw.';
            break;
    }
    const mode = supported
        ? classification.kind === 'text' ||
          classification.kind === 'json' ||
          classification.kind === 'image' ||
          classification.kind === 'markdown'
            ? classification.kind
            : 'placeholder'
        : 'placeholder';
    return {
        mime: classification.mime,
        normalizedMime: classification.normalizedMime,
        kind: classification.kind,
        supported,
        requiresTrust,
        active: classification.active,
        mode,
        reason,
        description
    };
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

function decodeBase64Strict(data: string): Uint8Array | undefined {
    if (typeof data !== 'string') {
        return undefined;
    }
    if (data.length === 0) {
        return new Uint8Array(0);
    }
    if (data.length % 4 !== 0) {
        return undefined;
    }
    let padding = 0;
    if (data.endsWith('==')) {
        padding = 2;
    } else if (data.endsWith('=')) {
        padding = 1;
    }
    const contentLength = data.length - padding;
    for (let index = 0; index < data.length; index += 1) {
        const code = data.charCodeAt(index);
        if (code === 61) {
            if (index < contentLength) {
                return undefined;
            }
            continue;
        }
        if (code >= 128 || BASE64_LOOKUP[code] < 0) {
            return undefined;
        }
    }
    if (contentLength % 4 === 1) {
        return undefined;
    }
    const byteLength = Math.floor((contentLength * 6) / 8);
    const bytes = new Uint8Array(byteLength);
    let accumulator = 0;
    let bits = 0;
    let offset = 0;
    for (let index = 0; index < contentLength; index += 1) {
        accumulator = (accumulator << 6) | BASE64_LOOKUP[data.charCodeAt(index)];
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            bytes[offset++] = (accumulator >> bits) & 0xff;
        }
    }
    return bytes;
}

function decodeUtf8(bytes: Uint8Array): string | undefined {
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        return undefined;
    }
}

function estimateByteLength(data: string, encoding: OutputEncoding): number {
    if (encoding === 'utf8') {
        return utf8ByteLength(data);
    }
    let padding = 0;
    if (data.endsWith('==')) {
        padding = 2;
    } else if (data.endsWith('=')) {
        padding = 1;
    }
    return Math.max(0, Math.floor((data.length * 3) / 4) - padding);
}

interface DecodedItemData {
    readonly byteLength?: number;
    readonly text?: string;
    readonly bytes?: Uint8Array;
    readonly error?: 'invalid' | 'oversized';
}

function decodeItemData(data: string, encoding: OutputEncoding): DecodedItemData {
    if (encoding === 'utf8') {
        const byteLength = utf8ByteLength(data);
        if (byteLength > NOTEBOOK_OUTPUT_TRUST_LIMITS.maxItemBytes) {
            return { byteLength, error: 'oversized' };
        }
        return { byteLength, text: data };
    }
    const estimated = estimateByteLength(data, encoding);
    if (estimated > NOTEBOOK_OUTPUT_TRUST_LIMITS.maxItemBytes + 3) {
        return { byteLength: estimated, error: 'oversized' };
    }
    const bytes = decodeBase64Strict(data);
    if (!bytes) {
        return { byteLength: estimated, error: 'invalid' };
    }
    if (bytes.byteLength > NOTEBOOK_OUTPUT_TRUST_LIMITS.maxItemBytes) {
        return { byteLength: bytes.byteLength, error: 'oversized' };
    }
    return { byteLength: bytes.byteLength, text: decodeUtf8(bytes), bytes };
}

export function truncateUtf8Preview(
    text: string,
    maxBytes: number = NOTEBOOK_OUTPUT_TRUST_LIMITS.maxTextPreviewBytes
): { text: string; previewByteLength: number; displayTruncated: boolean } {
    const total = utf8ByteLength(text);
    if (total <= maxBytes) {
        return { text, previewByteLength: total, displayTruncated: false };
    }
    let used = 0;
    let preview = '';
    for (const character of text) {
        const size = utf8ByteLength(character);
        if (used + size > maxBytes) {
            break;
        }
        preview += character;
        used += size;
    }
    return { text: preview, previewByteLength: used, displayTruncated: true };
}

function measureJsonBounds(
    value: unknown
): { depth: number; nodes: number } | { exceeded: 'depth' | 'nodes'; depth: number; nodes: number } {
    let maxDepth = 0;
    let nodes = 0;
    const stack: Array<{ value: unknown; depth: number }> = [{ value, depth: 0 }];
    while (stack.length > 0) {
        const entry = stack.pop()!;
        nodes += 1;
        if (nodes > NOTEBOOK_OUTPUT_TRUST_LIMITS.maxJsonNodes) {
            return { exceeded: 'nodes', depth: maxDepth, nodes };
        }
        if (entry.depth > maxDepth) {
            maxDepth = entry.depth;
            if (maxDepth > NOTEBOOK_OUTPUT_TRUST_LIMITS.maxJsonDepth) {
                return { exceeded: 'depth', depth: maxDepth, nodes };
            }
        }
        const current = entry.value;
        if (current !== null && typeof current === 'object') {
            if (Array.isArray(current)) {
                for (const child of current) {
                    stack.push({ value: child, depth: entry.depth + 1 });
                }
            } else {
                for (const child of Object.values(current as Record<string, unknown>)) {
                    stack.push({ value: child, depth: entry.depth + 1 });
                }
            }
        }
    }
    return { depth: maxDepth, nodes };
}

function readUInt32BE(bytes: Uint8Array, offset: number): number {
    return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function readPngDimensions(bytes: Uint8Array): { width: number; height: number } | undefined {
    if (bytes.length < 24) {
        return undefined;
    }
    const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    for (let index = 0; index < signature.length; index += 1) {
        if (bytes[index] !== signature[index]) {
            return undefined;
        }
    }
    if (readUInt32BE(bytes, 8) !== 13 || bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) {
        return undefined;
    }
    const width = readUInt32BE(bytes, 16);
    const height = readUInt32BE(bytes, 20);
    if (width <= 0 || height <= 0) {
        return undefined;
    }
    return { width, height };
}

function readJpegDimensions(bytes: Uint8Array): { width: number; height: number } | undefined {
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
        return undefined;
    }
    let offset = 2;
    while (offset + 1 < bytes.length) {
        while (offset < bytes.length && bytes[offset] === 0xff) {
            offset += 1;
        }
        if (offset >= bytes.length) {
            return undefined;
        }
        const marker = bytes[offset];
        offset += 1;
        if (marker === 0xd9 || marker === 0xda) {
            return undefined;
        }
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
            continue;
        }
        if (offset + 2 > bytes.length) {
            return undefined;
        }
        const segmentLength = (bytes[offset] << 8) | bytes[offset + 1];
        if (segmentLength < 2 || offset + segmentLength > bytes.length) {
            return undefined;
        }
        const isStartOfFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
        if (isStartOfFrame) {
            if (segmentLength < 7) {
                return undefined;
            }
            const height = (bytes[offset + 3] << 8) | bytes[offset + 4];
            const width = (bytes[offset + 5] << 8) | bytes[offset + 6];
            if (width <= 0 || height <= 0) {
                return undefined;
            }
            return { width, height };
        }
        offset += segmentLength;
    }
    return undefined;
}

function sanitizePassiveMarkdown(text: string): string {
    let sanitized = text;
    sanitized = sanitized.replace(/^\s*\[[^\]]+\]:\s*\S+.*$/gm, '');
    sanitized = sanitized.replace(/!?\[([^\]]*)\]\((?:[^()]|\([^)]*\))*\)/g, '$1');
    sanitized = sanitized.replace(/!?\[([^\]]*)\]\[[^\]]*\]/g, '$1');
    sanitized = sanitized.replace(/<([^>]*)>/g, (_match, inner: string) => `&lt;${inner}&gt;`);
    sanitized = sanitized.replace(/\b(?:javascript|vbscript|command|file|data|vscode|vscode-insiders):/gi, 'blocked:');
    return sanitized;
}

function isOutputLimited(bundle: NotebookOutputTrustBundle, item: NotebookOutputTrustItem | undefined): boolean {
    if (bundle.metadata?.outputLimited === true) {
        return true;
    }
    return item?.metadata?.outputLimited === true;
}

function defaultPlaceholderDetail(reason: OutputPlaceholderReason): string {
    switch (reason) {
        case 'unsafeMime':
            return 'active or interactive output is not rendered';
        case 'untrusted':
            return 'output requires a trusted workspace';
        case 'unsupported':
            return 'unsupported output type is preserved but not displayed';
        case 'oversized':
            return 'output exceeds supported size or dimension limits';
        case 'bounds':
            return 'output exceeds structured data bounds';
        case 'invalid':
        default:
            return 'output data is invalid';
    }
}

function createPlaceholder(
    mime: string,
    reason: OutputPlaceholderReason,
    outputLimited: boolean,
    byteLength: number | undefined,
    detail?: string
): SafePlaceholderOutputProjection {
    const label = sanitizeMimeLabel(mime);
    const size = byteLength !== undefined ? ` (${byteLength} bytes)` : '';
    return {
        kind: 'placeholder',
        mime: label,
        ...(byteLength !== undefined ? { byteLength } : {}),
        reason,
        message: `[Output not rendered: ${label}${size} — ${detail ?? defaultPlaceholderDetail(reason)}]`,
        displayTruncated: false,
        outputLimited
    };
}

interface ItemEvaluation {
    readonly projection?: SafeOutputProjection;
    readonly placeholder: SafePlaceholderOutputProjection;
}

function evaluateItem(item: NotebookOutputTrustItem, trusted: boolean, bundle: NotebookOutputTrustBundle): ItemEvaluation {
    const outputLimited = isOutputLimited(bundle, item);
    const classification = classifyOutputMime(item?.mime);
    const encoding: OutputEncoding =
        item?.encoding === 'base64' ? 'base64' : item?.encoding === 'utf8' ? 'utf8' : classification.kind === 'image' ? 'base64' : 'utf8';
    if (!item || typeof item !== 'object' || typeof item.data !== 'string') {
        const placeholder = createPlaceholder(classification.mime, 'invalid', outputLimited, undefined, 'output item has invalid data');
        return { placeholder };
    }
    const byteEstimate = estimateByteLength(item.data, encoding);
    if (!classification.valid) {
        const placeholder = createPlaceholder(classification.mime, 'invalid', outputLimited, byteEstimate, 'invalid MIME type');
        return { placeholder };
    }
    switch (classification.kind) {
        case 'active':
        case 'widget': {
            const placeholder = createPlaceholder(classification.mime, 'unsafeMime', outputLimited, byteEstimate);
            return { placeholder };
        }
        case 'unknown': {
            const placeholder = createPlaceholder(classification.mime, 'unsupported', outputLimited, byteEstimate);
            return { placeholder };
        }
        case 'text': {
            const decoded = decodeItemData(item.data, encoding);
            if (decoded.error === 'oversized') {
                const placeholder = createPlaceholder(classification.mime, 'oversized', outputLimited, decoded.byteLength);
                return { placeholder };
            }
            if (decoded.error === 'invalid' || decoded.text === undefined) {
                const placeholder = createPlaceholder(
                    classification.mime,
                    'invalid',
                    outputLimited,
                    decoded.byteLength,
                    'output data could not be decoded as UTF-8 text'
                );
                return { placeholder };
            }
            const preview = truncateUtf8Preview(formatNotebookOutputText(classification.mime, decoded.text));
            return {
                placeholder: createPlaceholder(classification.mime, 'invalid', outputLimited, decoded.byteLength),
                projection: {
                    kind: 'text',
                    mime: classification.mime,
                    text: preview.text,
                    byteLength: decoded.byteLength ?? byteEstimate,
                    previewByteLength: preview.previewByteLength,
                    displayTruncated: preview.displayTruncated,
                    outputLimited
                }
            };
        }
        case 'markdown': {
            if (!trusted) {
                const placeholder = createPlaceholder(classification.mime, 'untrusted', outputLimited, byteEstimate);
                return { placeholder };
            }
            const decoded = decodeItemData(item.data, encoding);
            if (decoded.error === 'oversized') {
                const placeholder = createPlaceholder(classification.mime, 'oversized', outputLimited, decoded.byteLength);
                return { placeholder };
            }
            if (decoded.error === 'invalid' || decoded.text === undefined) {
                const placeholder = createPlaceholder(
                    classification.mime,
                    'invalid',
                    outputLimited,
                    decoded.byteLength,
                    'markdown data could not be decoded'
                );
                return { placeholder };
            }
            const sanitized = sanitizePassiveMarkdown(decoded.text);
            const preview = truncateUtf8Preview(sanitized);
            return {
                placeholder: createPlaceholder(classification.mime, 'invalid', outputLimited, decoded.byteLength),
                projection: {
                    kind: 'markdown',
                    mime: 'text/markdown',
                    text: preview.text,
                    byteLength: decoded.byteLength ?? byteEstimate,
                    previewByteLength: preview.previewByteLength,
                    inert: true,
                    allowHtml: false,
                    allowLinks: false,
                    allowImages: false,
                    displayTruncated: preview.displayTruncated,
                    outputLimited
                }
            };
        }
        case 'json': {
            if (!trusted) {
                const placeholder = createPlaceholder(classification.mime, 'untrusted', outputLimited, byteEstimate);
                return { placeholder };
            }
            const decoded = decodeItemData(item.data, encoding);
            if (decoded.error === 'oversized') {
                const placeholder = createPlaceholder(classification.mime, 'oversized', outputLimited, decoded.byteLength);
                return { placeholder };
            }
            if (decoded.error === 'invalid' || decoded.text === undefined) {
                const placeholder = createPlaceholder(
                    classification.mime,
                    'invalid',
                    outputLimited,
                    decoded.byteLength,
                    'JSON output could not be decoded'
                );
                return { placeholder };
            }
            let parsed: unknown;
            try {
                parsed = JSON.parse(decoded.text);
            } catch {
                const placeholder = createPlaceholder(
                    classification.mime,
                    'invalid',
                    outputLimited,
                    decoded.byteLength,
                    'JSON output is malformed'
                );
                return { placeholder };
            }
            const bounds = measureJsonBounds(parsed);
            if ('exceeded' in bounds) {
                const placeholder = createPlaceholder(
                    classification.mime,
                    'bounds',
                    outputLimited,
                    decoded.byteLength,
                    bounds.exceeded === 'depth'
                        ? `JSON exceeds maximum depth ${NOTEBOOK_OUTPUT_TRUST_LIMITS.maxJsonDepth}`
                        : `JSON exceeds maximum node count ${NOTEBOOK_OUTPUT_TRUST_LIMITS.maxJsonNodes}`
                );
                return { placeholder };
            }
            const preview = truncateUtf8Preview(decoded.text);
            return {
                placeholder: createPlaceholder(classification.mime, 'invalid', outputLimited, decoded.byteLength),
                projection: {
                    kind: 'json',
                    mime: 'application/json',
                    text: preview.text,
                    byteLength: decoded.byteLength ?? byteEstimate,
                    previewByteLength: preview.previewByteLength,
                    displayTruncated: preview.displayTruncated,
                    outputLimited
                }
            };
        }
        case 'image': {
            if (encoding !== 'base64') {
                const placeholder = createPlaceholder(
                    classification.mime,
                    'invalid',
                    outputLimited,
                    byteEstimate,
                    'PNG/JPEG output must be base64 encoded'
                );
                return { placeholder };
            }
            const decoded = decodeItemData(item.data, encoding);
            if (decoded.error === 'oversized') {
                const placeholder = createPlaceholder(classification.mime, 'oversized', outputLimited, decoded.byteLength);
                return { placeholder };
            }
            if (decoded.error === 'invalid' || !decoded.bytes) {
                const placeholder = createPlaceholder(
                    classification.mime,
                    'invalid',
                    outputLimited,
                    decoded.byteLength,
                    'image data is not valid base64'
                );
                return { placeholder };
            }
            const dimensions = classification.mime === 'image/png' ? readPngDimensions(decoded.bytes) : readJpegDimensions(decoded.bytes);
            if (!dimensions) {
                const placeholder = createPlaceholder(
                    classification.mime,
                    'invalid',
                    outputLimited,
                    decoded.bytes.byteLength,
                    'image header is malformed'
                );
                return { placeholder };
            }
            const pixels = dimensions.width * dimensions.height;
            if (
                dimensions.width > NOTEBOOK_OUTPUT_TRUST_LIMITS.maxImagePixels ||
                dimensions.height > NOTEBOOK_OUTPUT_TRUST_LIMITS.maxImagePixels ||
                pixels > NOTEBOOK_OUTPUT_TRUST_LIMITS.maxImagePixels
            ) {
                const placeholder = createPlaceholder(
                    classification.mime,
                    'oversized',
                    outputLimited,
                    decoded.bytes.byteLength,
                    `image dimensions ${dimensions.width}x${dimensions.height} exceed the ${NOTEBOOK_OUTPUT_TRUST_LIMITS.maxImagePixels} pixel cap`
                );
                return { placeholder };
            }
            return {
                placeholder: createPlaceholder(classification.mime, 'invalid', outputLimited, decoded.bytes.byteLength),
                projection: {
                    kind: 'image',
                    mime: classification.mime as 'image/png' | 'image/jpeg',
                    data: item.data,
                    encoding: 'base64',
                    byteLength: decoded.bytes.byteLength,
                    width: dimensions.width,
                    height: dimensions.height,
                    pixels,
                    displayTruncated: false,
                    outputLimited
                }
            };
        }
    }
    return { placeholder: createPlaceholder(classification.mime, 'unsupported', outputLimited, byteEstimate) };
}

/**
 * Passive projection priority for one display result, independent of MIME item
 * order in the saved or live bundle:
 * 1. validated PNG
 * 2. validated JPEG
 * 3. trusted semantic JSON / Markdown
 * 4. passive text (plain text, stdout, stderr, traceback)
 *
 * Specialized scientific projections (charts, tables, meshes, bounded
 * animations and passive widget summaries) are ranked ahead of this safe
 * fallback by the Results projection layer when the workspace is trusted.
 */
function passiveProjectionRank(item: NotebookOutputTrustItem | undefined, trusted: boolean): number | undefined {
    if (!item || typeof item !== 'object') {
        return undefined;
    }
    const classification = classifyOutputMime(item.mime);
    if (classification.kind === 'image') {
        return classification.normalizedMime === 'image/png' ? 0 : 1;
    }
    if (trusted && classification.normalizedMime === 'application/json') {
        return 2;
    }
    if (trusted && classification.normalizedMime === 'text/markdown') {
        return 3;
    }
    if (classification.kind === 'text') {
        return 4;
    }
    return undefined;
}

/**
 * Select a bounded passive projection for an output bundle by representation
 * priority rather than stored item order. A malformed or oversized preferred
 * representation falls through to the next safe candidate once per candidate.
 * When no candidate is usable, an inert placeholder naming the highest-ranked
 * or primary MIME type is returned. The input bundle is never mutated.
 */
export function selectSafeOutputProjection(bundle: NotebookOutputTrustBundle, options: OutputTrustOptions): SafeOutputProjection {
    const trusted = options?.workspaceTrusted === true;
    const items = bundle && Array.isArray(bundle.items) ? bundle.items : [];
    const bundleLimited = bundle?.metadata?.outputLimited === true;
    if (items.length === 0) {
        return createPlaceholder('unknown', 'invalid', bundleLimited, 0, 'no output data');
    }
    for (const rank of [0, 1, 2, 3, 4]) {
        for (let index = 0; index < items.length; index += 1) {
            const candidate = items[index];
            if (passiveProjectionRank(candidate, trusted) !== rank) {
                continue;
            }
            const evaluation = evaluateItem(candidate, trusted, bundle);
            if (evaluation.projection) {
                return evaluation.projection;
            }
        }
    }
    return evaluateItem(items[0], trusted, bundle).placeholder;
}

/** Stable content key for a passive projection; includes original bytes so identical duplicates share one retry. */
export function passiveProjectionKey(projection: SafeOutputProjection): string {
    switch (projection.kind) {
        case 'image':
            return `image|${projection.mime}|${projection.data}`;
        case 'text':
        case 'markdown':
        case 'json':
            return `${projection.kind}|${projection.mime}|${projection.text}`;
        case 'placeholder':
            return `placeholder|${projection.mime}|${projection.reason}`;
    }
}

/**
 * Find the next valid passive candidate after a decode failure, skipping every
 * candidate whose content key was already tried for this output revision.
 * Returns undefined when no different safe candidate remains.
 */
export function selectSafeOutputAlternative(
    bundle: NotebookOutputTrustBundle,
    options: OutputTrustOptions,
    excludedKeys: ReadonlySet<string>
): SafeOutputProjection | undefined {
    const trusted = options?.workspaceTrusted === true;
    const items = bundle && Array.isArray(bundle.items) ? bundle.items : [];
    if (excludedKeys.size === 0) {
        return undefined;
    }
    for (const rank of [0, 1, 2, 3, 4]) {
        for (const candidate of items) {
            if (passiveProjectionRank(candidate, trusted) !== rank) {
                continue;
            }
            const evaluation = evaluateItem(candidate, trusted, bundle);
            if (evaluation.projection && !excludedKeys.has(passiveProjectionKey(evaluation.projection))) {
                return evaluation.projection;
            }
        }
    }
    return undefined;
}
