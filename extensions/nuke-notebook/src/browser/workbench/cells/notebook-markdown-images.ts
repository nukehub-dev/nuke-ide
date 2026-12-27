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
 * Pure Markdown image parsing, raster validation, attachment and workspace
 * path resolution, budget checks, and grouped cell-edit construction.
 *
 * All image destinations are parsed through markdown-it tokens and replaced
 * with plain text markers before the stock Markdown renderer runs, so a
 * browser never requests an image URL before the host validates it. Embedded
 * PNG/JPEG bytes are bounded and support only validated raster data; relative
 * references resolve against the notebook's own workspace root.
 *
 * @module nuke-notebook/browser/workbench/cells
 */

import markdownit from '@theia/core/shared/markdown-it';
import { URI } from '@theia/core/lib/common/uri';
import { CellEditType } from '@theia/notebook/lib/common';
import type { CellData, NotebookCellMetadata } from '@theia/notebook/lib/common';
import type { NotebookCellModel } from '@theia/notebook/lib/browser/view-model/notebook-cell-model';
import type { NotebookModel } from '@theia/notebook/lib/browser/view-model/notebook-model';
import type { NotebookImageDescriptor } from '../../results/notebook-image-viewer';
import { createMarkdownHtmlGuard, type MarkdownHtmlGuard } from './notebook-markdown-safety';

export const NOTEBOOK_MARKDOWN_IMAGE_LIMITS = {
    maxImageBytes: 8 * 1024 * 1024,
    maxImagePixels: 16 * 1024 * 1024,
    maxCellAttachmentBytes: 16 * 1024 * 1024,
    maxDocumentAttachmentBytes: 64 * 1024 * 1024,
    maxBase64Characters: Math.ceil((8 * 1024 * 1024) / 3) * 4,
    maxImagesPerCell: 32
} as const;

export type MarkdownImageFailureReason =
    | 'invalid'
    | 'unsupported'
    | 'oversized'
    | 'pixels'
    | 'malformedAttachment'
    | 'missingAttachment'
    | 'external'
    | 'notSaved'
    | 'untrusted'
    | 'unsafePath'
    | 'outsideWorkspace'
    | 'symlink'
    | 'notFile'
    | 'missingFile'
    | 'readFailed'
    | 'stale'
    | 'unsupportedRead';

export interface MarkdownImageFailure {
    readonly ok: false;
    readonly reason: MarkdownImageFailureReason;
    readonly message: string;
    readonly retryable: boolean;
    readonly instruction?: string;
}

export interface MarkdownImageDescriptorResult {
    readonly ok: true;
    readonly descriptor: NotebookImageDescriptor;
    readonly kind: 'attachment' | 'data' | 'file';
    readonly key?: string;
    readonly cacheHit?: boolean;
}

export type MarkdownImageResolution = MarkdownImageDescriptorResult | MarkdownImageFailure;

const MAX_MESSAGE_LENGTH = 240;
const MAX_DESTINATION_LENGTH = 4096;
const MAX_ATTACHMENT_NAME_LENGTH = 1024;
const MAX_ALT_LENGTH = 1000;
const MAX_ATTACHMENT_STEM_LENGTH = 100;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function boundedMessage(message: string): string {
    const text = typeof message === 'string' && message.trim().length > 0 ? message.trim() : 'The image could not be displayed.';
    return text.length > MAX_MESSAGE_LENGTH ? `${text.slice(0, MAX_MESSAGE_LENGTH - 3)}...` : text;
}

export function createMarkdownImageFailure(
    reason: MarkdownImageFailureReason,
    message: string,
    options: { readonly retryable?: boolean; readonly instruction?: string } = {}
): MarkdownImageFailure {
    return {
        ok: false,
        reason,
        message: boundedMessage(message),
        retryable: options.retryable === true,
        ...(options.instruction ? { instruction: boundedMessage(options.instruction) } : {})
    };
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return false;
    }
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

function hasOwn(record: object, key: string): boolean {
    return Object.prototype.hasOwnProperty.call(record, key);
}

function setOwnValue(record: Record<string, unknown>, key: string, value: unknown): void {
    Object.defineProperty(record, key, { value, enumerable: true, configurable: true, writable: true });
}

/** Clone JSON-safe notebook metadata without prototype-polluting assignments. */
export function cloneMetadataValue<T>(value: T): T {
    if (Array.isArray(value)) {
        return value.map((entry) => cloneMetadataValue(entry)) as unknown as T;
    }
    if (value && typeof value === 'object') {
        const source = value as unknown as Record<string, unknown>;
        const clone: Record<string, unknown> = {};
        for (const key of Object.keys(source)) {
            setOwnValue(clone, key, cloneMetadataValue(source[key]));
        }
        return clone as unknown as T;
    }
    return value;
}

export function hashText(value: string): string {
    let first = 0x811c9dc5;
    let second = 0x9e3779b9;
    for (let index = 0; index < value.length; index += 1) {
        const code = value.charCodeAt(index);
        first ^= code;
        first = Math.imul(first, 0x01000193) >>> 0;
        second ^= code + ((index & 0xffff) << 8);
        second = Math.imul(second, 0x85ebca6b) >>> 0;
    }
    return first.toString(16).padStart(8, '0') + second.toString(16).padStart(8, '0');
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

export function serializedByteLength(value: unknown): number {
    try {
        const serialized = JSON.stringify(value);
        return typeof serialized === 'string' ? utf8ByteLength(serialized) : 0;
    } catch {
        return Number.POSITIVE_INFINITY;
    }
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_LOOKUP = (() => {
    const table = new Int16Array(128).fill(-1);
    for (let index = 0; index < BASE64_ALPHABET.length; index += 1) {
        table[BASE64_ALPHABET.charCodeAt(index)] = index;
    }
    return table;
})();

/** Strict base64 decoder matching the trust policy; no whitespace or URL-safe alphabet. */
export function decodeBase64Strict(data: string): Uint8Array | undefined {
    if (typeof data !== 'string' || data.length === 0 || data.length % 4 !== 0) {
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
        accumulator = ((accumulator << 6) | BASE64_LOOKUP[data.charCodeAt(index)]) & 0xffffff;
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            bytes[offset++] = (accumulator >> bits) & 0xff;
        }
    }
    return bytes;
}

export function encodeBase64(bytes: Uint8Array): string {
    if (bytes.byteLength === 0) {
        return '';
    }
    let output = '';
    const chunkSize = 0x6000;
    for (let chunkStart = 0; chunkStart < bytes.byteLength; chunkStart += chunkSize) {
        const chunkEnd = Math.min(bytes.byteLength, chunkStart + chunkSize);
        for (let index = chunkStart; index < chunkEnd; index += 3) {
            const first = bytes[index];
            const second = index + 1 < chunkEnd ? bytes[index + 1] : undefined;
            const third = index + 2 < chunkEnd ? bytes[index + 2] : undefined;
            output += BASE64_ALPHABET[first >> 2];
            output += BASE64_ALPHABET[((first & 0x03) << 4) | ((second ?? 0) >> 4)];
            output += second === undefined ? '=' : BASE64_ALPHABET[((second & 0x0f) << 2) | ((third ?? 0) >> 6)];
            output += third === undefined ? '=' : BASE64_ALPHABET[third & 0x3f];
        }
    }
    return output;
}

function readUInt32BE(bytes: Uint8Array, offset: number): number {
    return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

export function readPngDimensions(bytes: Uint8Array): { width: number; height: number } | undefined {
    if (bytes.length < 24) {
        return undefined;
    }
    for (let index = 0; index < PNG_SIGNATURE.length; index += 1) {
        if (bytes[index] !== PNG_SIGNATURE[index]) {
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

export function readJpegDimensions(bytes: Uint8Array): { width: number; height: number } | undefined {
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

export function detectImageMime(bytes: Uint8Array): 'image/png' | 'image/jpeg' | undefined {
    if (bytes.length >= PNG_SIGNATURE.length) {
        let png = true;
        for (let index = 0; index < PNG_SIGNATURE.length; index += 1) {
            if (bytes[index] !== PNG_SIGNATURE[index]) {
                png = false;
                break;
            }
        }
        if (png) {
            return 'image/png';
        }
    }
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
        return 'image/jpeg';
    }
    return undefined;
}

export interface ValidatedRasterBytes {
    readonly ok: true;
    readonly mime: 'image/png' | 'image/jpeg';
    readonly base64: string;
    readonly byteLength: number;
    readonly width: number;
    readonly height: number;
    readonly pixels: number;
    readonly descriptor: NotebookImageDescriptor;
}

export interface ValidatedRasterFailure {
    readonly ok: false;
    readonly reason: MarkdownImageFailureReason;
    readonly message: string;
}

function validateRasterDimensions(
    mime: 'image/png' | 'image/jpeg',
    bytes: Uint8Array,
    base64: string
): ValidatedRasterBytes | ValidatedRasterFailure {
    const dimensions = mime === 'image/png' ? readPngDimensions(bytes) : readJpegDimensions(bytes);
    if (!dimensions) {
        return {
            ok: false,
            reason: 'invalid',
            message: mime === 'image/png' ? 'Image data is not a valid PNG file.' : 'Image data is not a valid JPEG file.'
        };
    }
    const pixels = dimensions.width * dimensions.height;
    if (
        dimensions.width > NOTEBOOK_MARKDOWN_IMAGE_LIMITS.maxImagePixels ||
        dimensions.height > NOTEBOOK_MARKDOWN_IMAGE_LIMITS.maxImagePixels ||
        pixels > NOTEBOOK_MARKDOWN_IMAGE_LIMITS.maxImagePixels
    ) {
        return {
            ok: false,
            reason: 'pixels',
            message: `Image dimensions ${dimensions.width}×${dimensions.height} exceed the 16 megapixel limit.`
        };
    }
    const descriptor: NotebookImageDescriptor = {
        mime,
        data: base64,
        encoding: 'base64',
        byteLength: bytes.byteLength,
        width: dimensions.width,
        height: dimensions.height,
        pixels
    };
    return {
        ok: true,
        mime,
        base64,
        byteLength: bytes.byteLength,
        width: dimensions.width,
        height: dimensions.height,
        pixels,
        descriptor
    };
}

/** Validate raw PNG/JPEG bytes, ignoring any filename or declared MIME. */
export function validateRasterBytes(bytes: Uint8Array): ValidatedRasterBytes | ValidatedRasterFailure {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
        return { ok: false, reason: 'invalid', message: 'Image data is empty.' };
    }
    if (bytes.byteLength > NOTEBOOK_MARKDOWN_IMAGE_LIMITS.maxImageBytes) {
        return { ok: false, reason: 'oversized', message: 'Image is larger than the 8 MiB limit.' };
    }
    const mime = detectImageMime(bytes);
    if (!mime) {
        return { ok: false, reason: 'unsupported', message: 'Only PNG and JPEG images are supported.' };
    }
    const base64 = encodeBase64(bytes);
    return validateRasterDimensions(mime, bytes, base64);
}

/** Validate strict base64 raster data against a declared PNG/JPEG MIME. */
export function validateBase64Raster(declaredMime: string, data: string): MarkdownImageResolution {
    const mime = declaredMime.trim().toLowerCase();
    if (mime !== 'image/png' && mime !== 'image/jpeg') {
        return createMarkdownImageFailure('unsupported', 'Only PNG and JPEG images are supported.');
    }
    if (typeof data !== 'string' || data.length === 0) {
        return createMarkdownImageFailure('invalid', 'Image data is empty.');
    }
    if (data.length > NOTEBOOK_MARKDOWN_IMAGE_LIMITS.maxBase64Characters) {
        return createMarkdownImageFailure('oversized', 'Image is larger than the 8 MiB limit.');
    }
    const bytes = decodeBase64Strict(data);
    if (!bytes) {
        return createMarkdownImageFailure('invalid', 'Image data is not valid base64.');
    }
    if (bytes.byteLength > NOTEBOOK_MARKDOWN_IMAGE_LIMITS.maxImageBytes) {
        return createMarkdownImageFailure('oversized', 'Image is larger than the 8 MiB limit.');
    }
    const actual = detectImageMime(bytes);
    if (!actual) {
        return createMarkdownImageFailure('invalid', 'Image data is not a PNG or JPEG image.');
    }
    if (actual !== mime) {
        return createMarkdownImageFailure('invalid', 'Image data does not match its declared PNG/JPEG type.');
    }
    const validated = validateRasterDimensions(actual, bytes, data);
    if (!validated.ok) {
        return createMarkdownImageFailure(validated.reason, validated.message);
    }
    return {
        ok: true,
        descriptor: validated.descriptor,
        kind: 'attachment'
    };
}

export interface ParsedMarkdownImage {
    readonly index: number;
    readonly start: number;
    readonly end: number;
    readonly alt: string;
    readonly destination: string;
    readonly title?: string;
    readonly reference: boolean;
}

export interface PreparedMarkdownImages {
    readonly markdown: string;
    readonly images: readonly ParsedMarkdownImage[];
    readonly prefix: string;
    /** True when parsing could not map every image; the whole cell is neutralized without rendering images. */
    readonly fallback: boolean;
    /** Markers used to keep raw HTML inert until the detached DOM is restored. */
    readonly htmlGuard: Pick<MarkdownHtmlGuard, 'lessThanMarker' | 'ampersandMarker'>;
}

function guardPreparedMarkdown(source: string, prepared: Omit<PreparedMarkdownImages, 'htmlGuard'>): PreparedMarkdownImages {
    const guard = createMarkdownHtmlGuard(prepared.markdown);
    return {
        ...prepared,
        markdown: guard.markdown,
        htmlGuard: { lessThanMarker: guard.lessThanMarker, ampersandMarker: guard.ampersandMarker }
    };
}

interface TokenLike {
    readonly type: string;
    readonly content?: string;
    readonly attrs?: ReadonlyArray<[string, string]> | null;
    readonly children?: readonly TokenLike[] | null;
    readonly map?: readonly [number, number] | null;
}

interface InlineCapture {
    readonly content: string;
    readonly images: CapturedImageSpan[];
}

interface CapturedImageSpan {
    readonly start: number;
    readonly end: number;
    readonly alt: string;
    readonly destination: string;
    readonly reference: boolean;
    readonly title?: string;
}

interface NormalizedLine {
    readonly text: string;
    readonly origStart: number;
    readonly normStart: number;
}

interface ContentLineSegment {
    readonly contentStart: number;
    readonly contentEnd: number;
    readonly rawLine: number;
    readonly rawColStart: number;
    readonly contentBase: number;
}

function buildNormalizedLines(source: string): NormalizedLine[] {
    const lines: NormalizedLine[] = [];
    let orig = 0;
    let norm = 0;
    while (orig <= source.length) {
        let end = orig;
        while (end < source.length && source[end] !== '\n' && source[end] !== '\r') {
            end += 1;
        }
        lines.push({ text: source.slice(orig, end), origStart: orig, normStart: norm });
        norm += end - orig;
        if (end >= source.length) {
            break;
        }
        const terminatorLength = source[end] === '\r' && source[end + 1] === '\n' ? 2 : 1;
        orig = end + terminatorLength;
        norm += 1;
        if (orig >= source.length) {
            lines.push({ text: '', origStart: orig, normStart: norm });
            break;
        }
    }
    if (lines.length === 0) {
        lines.push({ text: '', origStart: 0, normStart: 0 });
    }
    return lines;
}

function mapNormalizedOffsetToOriginal(lines: readonly NormalizedLine[], offset: number): number | undefined {
    if (!Number.isInteger(offset) || offset < 0) {
        return undefined;
    }
    let low = 0;
    let high = lines.length - 1;
    let found = -1;
    while (low <= high) {
        const mid = (low + high) >> 1;
        if (lines[mid].normStart <= offset) {
            found = mid;
            low = mid + 1;
        } else {
            high = mid - 1;
        }
    }
    if (found < 0) {
        return undefined;
    }
    const line = lines[found];
    const delta = offset - line.normStart;
    if (delta < 0 || delta > line.text.length) {
        // The offset belongs to the synthetic newline between this line and the next.
        if (delta === line.text.length + 1 && found + 1 < lines.length) {
            return lines[found + 1].origStart;
        }
        return undefined;
    }
    return line.origStart + delta;
}

function inlineTextFromTokens(tokens: readonly TokenLike[] | null | undefined): string {
    if (!tokens) {
        return '';
    }
    let text = '';
    for (const token of tokens) {
        switch (token.type) {
            case 'text':
            case 'text_special':
            case 'code_inline':
            case 'html_inline':
                text += token.content ?? '';
                break;
            case 'softbreak':
                text += '\n';
                break;
            case 'hardbreak':
                text += '\n';
                break;
            case 'image':
                text += inlineTextFromTokens(token.children);
                break;
            default:
                break;
        }
    }
    return text;
}

function attribute(token: TokenLike, name: string): string | undefined {
    for (const entry of token.attrs ?? []) {
        if (entry[0] === name) {
            return entry[1];
        }
    }
    return undefined;
}

function imageTokenChildrenAlt(token: TokenLike): string {
    const alt = inlineTextFromTokens(token.children);
    return alt.length > 0 ? alt : (token.content ?? '');
}

function neutralizeAllMarkdownImages(source: string): string {
    // Defuse image syntax only; raw HTML is neutralized by the shared HTML guard.
    return source.replace(/!/g, '\\!');
}

function uniqueMarkerPrefix(source: string): string {
    let prefix = 'NukeNotebookImageToken';
    while (source.includes(prefix)) {
        prefix += 'X';
    }
    return prefix;
}

/**
 * Parse Markdown image tokens and replace every valid image construct with a
 * benign plain text marker before any renderer sees the source.
 */
export function prepareMarkdownImages(source: string): PreparedMarkdownImages {
    if (typeof source !== 'string' || source.length === 0) {
        return guardPreparedMarkdown(typeof source === 'string' ? source : '', {
            markdown: typeof source === 'string' ? source : '',
            images: [],
            prefix: uniqueMarkerPrefix(''),
            fallback: false
        });
    }
    const prefix = uniqueMarkerPrefix(source);
    let mappedImages: ParsedMarkdownImage[];
    try {
        mappedImages = parseMarkdownImagesWithMarkdownIt(source);
    } catch {
        return guardPreparedMarkdown(source, {
            markdown: neutralizeAllMarkdownImages(source),
            images: [],
            prefix,
            fallback: true
        });
    }
    if (mappedImages === undefined || mappedImages.length > NOTEBOOK_MARKDOWN_IMAGE_LIMITS.maxImagesPerCell) {
        return guardPreparedMarkdown(source, {
            markdown: neutralizeAllMarkdownImages(source),
            images: [],
            prefix,
            fallback: true
        });
    }
    return guardPreparedMarkdown(source, {
        markdown: applyImageMarkers(source, mappedImages, prefix),
        images: mappedImages,
        prefix,
        fallback: false
    });
}

function applyImageMarkers(source: string, images: readonly ParsedMarkdownImage[], prefix: string): string {
    let result = '';
    let cursor = 0;
    for (const image of images) {
        result += source.slice(cursor, image.start);
        result += `${prefix}${image.index}End`;
        cursor = image.end;
    }
    result += source.slice(cursor);
    return result;
}

function parseMarkdownImagesWithMarkdownIt(source: string): ParsedMarkdownImage[] {
    const md = markdownit();
    const captures: InlineCapture[] = [];
    let parseDepth = 0;
    let activeCapture: InlineCapture | undefined;
    const normalizedRawDestinations = new Map<string, string[]>();

    const originalParse = md.inline.parse.bind(md.inline);
    md.inline.parse = (str: string, mdArg: typeof md, env: Record<string, unknown>, outTokens: never[]): void => {
        const isTop = parseDepth === 0;
        parseDepth += 1;
        const capture: InlineCapture | undefined = isTop ? { content: str, images: [] } : undefined;
        if (capture) {
            captures.push(capture);
        }
        const previousActive = activeCapture;
        if (isTop) {
            activeCapture = capture;
        }
        try {
            originalParse(str, mdArg, env, outTokens);
        } finally {
            activeCapture = previousActive;
            parseDepth -= 1;
        }
    };

    const originalNormalizeLink = md.normalizeLink.bind(md);
    md.normalizeLink = (url: string): string => {
        const normalized = originalNormalizeLink(url);
        let rawList = normalizedRawDestinations.get(normalized);
        if (!rawList) {
            rawList = [];
            normalizedRawDestinations.set(normalized, rawList);
        }
        if (!rawList.includes(url)) {
            rawList.push(url);
        }
        return normalized;
    };

    const helpers = md.helpers as unknown as {
        parseLinkDestination: (str: string, start: number, max: number) => { ok: boolean; pos: number; str: string };
    };
    const originalParseLinkDestination = helpers.parseLinkDestination;
    const destinationStack: Array<{ depth: number; values: string[] }> = [];
    helpers.parseLinkDestination = (str: string, start: number, max: number) => {
        const result = originalParseLinkDestination(str, start, max);
        const top = destinationStack[destinationStack.length - 1];
        if (top && top.depth === parseDepth && result.ok) {
            top.values.push(result.str);
        }
        return result;
    };

    const ruler = md.inline.ruler as unknown as {
        __rules__: Array<{ name: string; fn: (state: InlineStateLike, silent: boolean) => boolean }>;
    };
    const imageRule = ruler.__rules__.find((rule) => rule.name === 'image');
    if (!imageRule) {
        throw new Error('Markdown image rule unavailable');
    }
    const originalImageRule = imageRule.fn;
    imageRule.fn = (state: InlineStateLike, silent: boolean): boolean => {
        const start = state.pos;
        const capture = parseDepth === 1 ? activeCapture : undefined;
        const destinationValues: string[] = [];
        if (capture) {
            destinationStack.push({ depth: parseDepth, values: destinationValues });
        }
        let ok = false;
        try {
            ok = originalImageRule.call(imageRule, state, silent);
        } finally {
            if (capture) {
                destinationStack.pop();
            }
        }
        if (!ok) {
            return false;
        }
        if (capture && !silent) {
            const token = state.tokens[state.tokens.length - 1];
            if (token && token.type === 'image') {
                const normalizedDestination = attribute(token, 'src') ?? '';
                const rawDestination =
                    destinationValues.length > 0
                        ? destinationValues[0]
                        : chooseRawReferenceDestination(normalizedRawDestinations.get(normalizedDestination), normalizedDestination);
                const title = attribute(token, 'title');
                capture.images.push({
                    start,
                    end: state.pos,
                    alt: imageTokenChildrenAlt(token),
                    destination: rawDestination,
                    reference: destinationValues.length === 0,
                    ...(title !== undefined ? { title } : {})
                });
            }
        }
        return true;
    };

    const env: { references?: Record<string, unknown> } = {};
    const tokens = md.parse(source, env) as unknown as TokenLike[];
    const inlineTokens = tokens.filter((token) => token.type === 'inline');
    if (inlineTokens.length !== captures.length) {
        return [];
    }

    const lines = buildNormalizedLines(source);
    const mapped: Array<{ start: number; end: number; image: CapturedImageSpan }> = [];
    let inlineIndex = 0;
    let rowContext: { readonly line: number; cursor: number } | undefined;
    for (const token of tokens) {
        if (token.type === 'tr_open' && token.map) {
            rowContext = { line: token.map[0], cursor: 0 };
        } else if (token.type === 'tr_close') {
            rowContext = undefined;
        }
        if (token.type !== 'inline') {
            continue;
        }
        const capture = captures[inlineIndex++];
        if (!capture || capture.images.length === 0) {
            continue;
        }
        const segments = buildContentLineSegments(token, capture.content, lines, rowContext);
        if (!segments) {
            return [];
        }
        const rawStartEnd: Array<{ start: number; end: number; image: CapturedImageSpan }> = [];
        for (const image of capture.images) {
            const rawStart = mapContentOffset(segments, lines, image.start);
            const rawEnd = mapContentOffset(segments, lines, image.end);
            if (rawStart === undefined || rawEnd === undefined) {
                return [];
            }
            if (rawStart < 0 || rawEnd <= rawStart || rawEnd > source.length) {
                return [];
            }
            rawStartEnd.push({ start: rawStart, end: rawEnd, image });
        }
        mapped.push(...rawStartEnd.map(({ start, end, image }) => ({ image, start, end })));
    }

    mapped.sort((left, right) => left.start - right.start);
    const result: ParsedMarkdownImage[] = [];
    let previousEnd = 0;
    for (const entry of mapped) {
        if (entry.start < previousEnd) {
            return [];
        }
        previousEnd = entry.end;
        result.push({
            index: result.length,
            start: entry.start,
            end: entry.end,
            alt: entry.image.alt,
            destination: entry.image.destination,
            ...(entry.image.title !== undefined ? { title: entry.image.title } : {}),
            reference: entry.image.reference
        });
    }
    return result;
}

function chooseRawReferenceDestination(candidates: readonly string[] | undefined, fallback: string): string {
    if (!candidates || candidates.length === 0) {
        return fallback;
    }
    if (candidates.length === 1) {
        return candidates[0];
    }
    for (const candidate of candidates) {
        if (/%(?![0-9A-Fa-f]{2})/.test(candidate)) {
            return candidate;
        }
    }
    return candidates[0];
}

interface InlineStateLike {
    readonly src: string;
    pos: number;
    readonly posMax: number;
    readonly tokens: TokenLike[];
}

function buildContentLineSegments(
    token: TokenLike,
    content: string,
    lines: readonly NormalizedLine[],
    rowContext: { readonly line: number; cursor: number } | undefined
): ContentLineSegment[] | undefined {
    if (content.length === 0) {
        return [];
    }
    if (!token.map) {
        if (!rowContext || rowContext.line < 0 || rowContext.line >= lines.length) {
            return undefined;
        }
        const rawLine = lines[rowContext.line].text;
        let index = rawLine.indexOf(content, rowContext.cursor);
        let base = 0;
        let matchedLength = content.length;
        if (index < 0) {
            const trimmed = content.trim();
            if (trimmed) {
                index = rawLine.indexOf(trimmed, rowContext.cursor);
                base = content.indexOf(trimmed);
                matchedLength = trimmed.length;
            }
        }
        if (index < 0) {
            return undefined;
        }
        rowContext.cursor = index + matchedLength;
        return [
            {
                contentStart: 0,
                contentEnd: content.length,
                rawLine: rowContext.line,
                rawColStart: index,
                contentBase: base
            }
        ];
    }
    const [startLine, endLine] = token.map;
    const contentLines = content.split('\n');
    const segments: ContentLineSegment[] = [];
    let searchLine = startLine;
    let contentOffset = 0;
    for (const contentLine of contentLines) {
        let foundLine = -1;
        let foundCol = -1;
        let base = 0;
        if (contentLine.length === 0) {
            if (searchLine < endLine && searchLine < lines.length) {
                foundLine = searchLine;
                foundCol = 0;
            }
        } else {
            for (let lineIndex = searchLine; lineIndex < endLine && lineIndex < lines.length; lineIndex += 1) {
                const rawText = lines[lineIndex].text;
                let column = rawText.indexOf(contentLine);
                if (column >= 0) {
                    foundLine = lineIndex;
                    foundCol = column;
                    base = 0;
                    break;
                }
                const trimmed = contentLine.trim();
                if (trimmed && trimmed !== contentLine) {
                    column = rawText.indexOf(trimmed);
                    if (column >= 0) {
                        foundLine = lineIndex;
                        foundCol = column;
                        base = contentLine.indexOf(trimmed);
                        break;
                    }
                }
                const trimmedEnd = contentLine.trimEnd();
                if (trimmedEnd && trimmedEnd !== contentLine) {
                    column = rawText.indexOf(trimmedEnd);
                    if (column >= 0) {
                        foundLine = lineIndex;
                        foundCol = column;
                        base = 0;
                        break;
                    }
                }
            }
        }
        if (foundLine < 0) {
            return undefined;
        }
        segments.push({
            contentStart: contentOffset,
            contentEnd: contentOffset + contentLine.length,
            rawLine: foundLine,
            rawColStart: foundCol,
            contentBase: base
        });
        contentOffset += contentLine.length + 1;
        if (contentLine.length > 0) {
            searchLine = foundLine + 1;
        }
    }
    return segments;
}

function mapContentOffset(segments: readonly ContentLineSegment[], lines: readonly NormalizedLine[], offset: number): number | undefined {
    for (const segment of segments) {
        if (offset < segment.contentStart || offset > segment.contentEnd) {
            continue;
        }
        const delta = offset - segment.contentStart - segment.contentBase;
        if (delta < 0) {
            return undefined;
        }
        const normalizedOffset = lines[segment.rawLine].normStart + segment.rawColStart + delta;
        return mapNormalizedOffsetToOriginal(lines, normalizedOffset);
    }
    return undefined;
}

// ---------------------------------------------------------------------------
// Destination classification and embedded image validation
// ---------------------------------------------------------------------------

export type MarkdownImageDestination =
    | { readonly kind: 'attachment'; readonly name: string }
    | { readonly kind: 'data' }
    | { readonly kind: 'relative'; readonly path: string }
    | { readonly kind: 'external'; readonly scheme: string }
    | { readonly kind: 'invalid'; readonly failure: MarkdownImageFailure };

export type ParsedRelativeDestination =
    { readonly ok: true; readonly segments: readonly string[] } | { readonly ok: false; readonly failure: MarkdownImageFailure };

function hasMalformedPercentEscape(value: string): boolean {
    return /%(?![0-9A-Fa-f]{2})/.test(value);
}

export function parseRelativeImageDestination(rawPath: string): ParsedRelativeDestination {
    if (typeof rawPath !== 'string' || rawPath.length === 0) {
        return { ok: false, failure: createMarkdownImageFailure('invalid', 'Image path is empty.') };
    }
    if (rawPath.length > MAX_DESTINATION_LENGTH) {
        return { ok: false, failure: createMarkdownImageFailure('invalid', 'Image path is too long.') };
    }
    if (/[\u0000-\u001f\u007f]/.test(rawPath)) {
        return { ok: false, failure: createMarkdownImageFailure('unsafePath', 'Image path contains control characters.') };
    }
    if (rawPath.startsWith('//') || rawPath.startsWith('\\\\') || rawPath.startsWith('\\')) {
        return { ok: false, failure: createMarkdownImageFailure('unsafePath', 'UNC image paths are not accepted.') };
    }
    if (/^[A-Za-z]:/.test(rawPath)) {
        return { ok: false, failure: createMarkdownImageFailure('unsafePath', 'Absolute drive image paths are not accepted.') };
    }
    if (rawPath.startsWith('/')) {
        return { ok: false, failure: createMarkdownImageFailure('unsafePath', 'Absolute image paths are not accepted.') };
    }
    if (rawPath.includes('\\')) {
        return { ok: false, failure: createMarkdownImageFailure('unsafePath', 'Image paths must use forward slashes.') };
    }
    if (rawPath.includes('?') || rawPath.includes('#')) {
        return { ok: false, failure: createMarkdownImageFailure('unsafePath', 'Image paths must not include query or fragment parts.') };
    }
    if (rawPath.endsWith('/')) {
        return { ok: false, failure: createMarkdownImageFailure('notFile', 'Image path must name a file.') };
    }
    if (hasMalformedPercentEscape(rawPath)) {
        return { ok: false, failure: createMarkdownImageFailure('unsafePath', 'Image path contains a malformed escape sequence.') };
    }
    const rawSegments = rawPath.split('/');
    const segments: string[] = [];
    for (const rawSegment of rawSegments) {
        if (rawSegment.length === 0) {
            return { ok: false, failure: createMarkdownImageFailure('unsafePath', 'Image path has an empty path segment.') };
        }
        let decoded: string;
        try {
            decoded = decodeURIComponent(rawSegment);
        } catch {
            return { ok: false, failure: createMarkdownImageFailure('unsafePath', 'Image path contains a malformed escape sequence.') };
        }
        if (decoded === '.' || decoded === '..') {
            if (rawSegment !== decoded) {
                return { ok: false, failure: createMarkdownImageFailure('unsafePath', 'Encoded dot path segments are not accepted.') };
            }
            segments.push(decoded);
            continue;
        }
        if (decoded.length === 0 || /[\/\\\u0000-\u001f\u007f?#:]/.test(decoded)) {
            return { ok: false, failure: createMarkdownImageFailure('unsafePath', 'Image path contains an unsafe decoded character.') };
        }
        segments.push(decoded);
    }
    return { ok: true, segments };
}

export function classifyMarkdownImageDestination(destination: string): MarkdownImageDestination {
    if (typeof destination !== 'string' || destination.length === 0) {
        return { kind: 'invalid', failure: createMarkdownImageFailure('invalid', 'Image destination is empty.') };
    }
    const lower = destination.toLowerCase();
    if (lower.startsWith('attachment:')) {
        const rawName = destination.slice('attachment:'.length);
        if (rawName.length === 0 || rawName.length > MAX_ATTACHMENT_NAME_LENGTH) {
            return { kind: 'invalid', failure: createMarkdownImageFailure('malformedAttachment', 'The image attachment name is invalid.') };
        }
        if (/[\u0000-\u001f\u007f]/.test(rawName) || hasMalformedPercentEscape(rawName)) {
            return {
                kind: 'invalid',
                failure: createMarkdownImageFailure('malformedAttachment', 'The image attachment name is malformed.')
            };
        }
        let name: string;
        try {
            name = decodeURIComponent(rawName);
        } catch {
            return {
                kind: 'invalid',
                failure: createMarkdownImageFailure('malformedAttachment', 'The image attachment name is malformed.')
            };
        }
        if (name.length === 0 || name.length > MAX_ATTACHMENT_NAME_LENGTH || /[\u0000-\u001f\u007f]/.test(name)) {
            return {
                kind: 'invalid',
                failure: createMarkdownImageFailure('malformedAttachment', 'The image attachment name is malformed.')
            };
        }
        return { kind: 'attachment', name };
    }
    if (lower.startsWith('data:')) {
        return { kind: 'data' };
    }
    if (/^[A-Za-z]:/.test(destination)) {
        return { kind: 'invalid', failure: createMarkdownImageFailure('unsafePath', 'Absolute drive image paths are not accepted.') };
    }
    const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(destination);
    if (scheme) {
        return { kind: 'external', scheme: scheme[1].toLowerCase() };
    }
    if (destination.startsWith('//') || destination.startsWith('\\\\') || destination.startsWith('\\')) {
        return { kind: 'invalid', failure: createMarkdownImageFailure('unsafePath', 'UNC image paths are not accepted.') };
    }
    const parsed = parseRelativeImageDestination(destination);
    if (!parsed.ok) {
        return { kind: 'invalid', failure: parsed.failure };
    }
    return { kind: 'relative', path: destination };
}

function ownMimeValue(bundle: Record<string, unknown>, mime: string): string | undefined {
    for (const key of Object.keys(bundle)) {
        if (key.trim().toLowerCase() === mime && typeof bundle[key] === 'string') {
            return bundle[key] as string;
        }
    }
    return undefined;
}

/** Resolve one cell-owned attachment key; never reads prototype properties or mutates metadata. */
export function resolveAttachmentImage(metadata: unknown, name: string): MarkdownImageResolution {
    const metadataRecord = typeof metadata === 'object' && metadata !== null ? (metadata as Record<string, unknown>) : undefined;
    const attachments = metadataRecord && hasOwn(metadataRecord, 'attachments') ? metadataRecord.attachments : undefined;
    if (!isPlainObject(attachments)) {
        return createMarkdownImageFailure('missingAttachment', 'Image attachment is missing from this cell.');
    }
    if (!hasOwn(attachments, name)) {
        return createMarkdownImageFailure('missingAttachment', 'Image attachment is missing from this cell.');
    }
    const bundle = attachments[name];
    if (!isPlainObject(bundle)) {
        return createMarkdownImageFailure('malformedAttachment', 'The image attachment is malformed.');
    }
    const keys = Object.keys(bundle);
    let foundImageAlternative = false;
    let firstFailure: MarkdownImageFailure | undefined;
    for (const key of keys) {
        const normalizedMime = key.trim().toLowerCase();
        if (normalizedMime !== 'image/png' && normalizedMime !== 'image/jpeg') {
            continue;
        }
        foundImageAlternative = true;
        const value = bundle[key];
        if (typeof value !== 'string') {
            firstFailure ??= createMarkdownImageFailure('malformedAttachment', 'The image attachment data is malformed.');
            continue;
        }
        const validated = validateBase64Raster(normalizedMime, value);
        if (validated.ok) {
            return { ok: true, descriptor: validated.descriptor, kind: 'attachment', key: name };
        }
        firstFailure ??= validated;
    }
    if (!foundImageAlternative) {
        return createMarkdownImageFailure('unsupported', 'This attachment is not a PNG or JPEG image.');
    }
    return firstFailure ?? createMarkdownImageFailure('malformedAttachment', 'The image attachment is malformed.');
}

/** Resolve a bounded base64 PNG/JPEG data URI. */
export function resolveDataUriImage(destination: string): MarkdownImageResolution {
    if (typeof destination !== 'string' || !destination.toLowerCase().startsWith('data:')) {
        return createMarkdownImageFailure('invalid', 'The image data URI is malformed.');
    }
    const comma = destination.indexOf(',');
    if (comma < 0) {
        return createMarkdownImageFailure('invalid', 'The image data URI is malformed.');
    }
    const header = destination.slice('data:'.length, comma);
    const data = destination.slice(comma + 1);
    const parts = header.split(';').map((part) => part.trim());
    if (parts.length < 2) {
        return createMarkdownImageFailure('unsupported', 'Data images must be base64-encoded PNG or JPEG.');
    }
    const mime = parts[0].toLowerCase();
    if (mime !== 'image/png' && mime !== 'image/jpeg') {
        return createMarkdownImageFailure('unsupported', 'Only PNG and JPEG data images are supported.');
    }
    if (parts.length !== 2 || parts[1].toLowerCase() !== 'base64') {
        return createMarkdownImageFailure('unsupported', 'Data images must be base64-encoded PNG or JPEG.');
    }
    const validated = validateBase64Raster(mime, data);
    if (!validated.ok) {
        return validated;
    }
    return { ok: true, descriptor: validated.descriptor, kind: 'data' };
}

/** Resolve attachment, data and rejected destinations without touching any file. */
export function resolveNonFileMarkdownImage(destination: string, metadata: unknown): MarkdownImageResolution {
    const classified = classifyMarkdownImageDestination(destination);
    if (classified.kind === 'invalid') {
        return classified.failure;
    }
    if (classified.kind === 'attachment') {
        return resolveAttachmentImage(metadata, classified.name);
    }
    if (classified.kind === 'data') {
        return resolveDataUriImage(destination);
    }
    if (classified.kind === 'external') {
        return createMarkdownImageFailure('external', 'Remote and non-file images are not loaded.');
    }
    return createMarkdownImageFailure('notSaved', 'Local workspace images require an open saved notebook.');
}

// ---------------------------------------------------------------------------
// Workspace relative path resolution and link generation
// ---------------------------------------------------------------------------

export function normalizePathForCompare(raw: string): string {
    let path = (typeof raw === 'string' ? raw : '').replace(/\\/g, '/');
    while (path.length > 1 && path.endsWith('/')) {
        path = path.slice(0, -1);
    }
    return path || '/';
}

function normalizeRootPath(raw: string): string {
    return normalizePathForCompare(raw);
}

function isPathInsideRoot(path: string, root: string): boolean {
    if (root === '/') {
        return path.startsWith('/');
    }
    return path === root || path.startsWith(`${root}/`);
}

function splitRelativePath(path: string, root: string): string[] | undefined {
    const normalizedPath = normalizeRootPath(path);
    const normalizedRoot = normalizeRootPath(root);
    if (!isPathInsideRoot(normalizedPath, normalizedRoot)) {
        return undefined;
    }
    const relative = normalizedRoot === '/' ? normalizedPath.slice(1) : normalizedPath.slice(normalizedRoot.length + 1);
    if (relative.length === 0) {
        return [];
    }
    return relative.split('/').filter((segment) => segment.length > 0);
}

function joinRootPath(root: string, segments: readonly string[]): string {
    const normalizedRoot = normalizeRootPath(root);
    if (segments.length === 0) {
        return normalizedRoot;
    }
    return normalizedRoot === '/' ? `/${segments.join('/')}` : `${normalizedRoot}/${segments.join('/')}`;
}

function uriPathString(uri: URI): string | undefined {
    try {
        const path = uri.path.toString();
        return path.length > 0 ? path : undefined;
    } catch {
        return undefined;
    }
}

function normalizeUriOrUndefined(value: unknown): URI | undefined {
    if (!value) {
        return undefined;
    }
    try {
        if (value instanceof URI) {
            return value;
        }
        if (typeof value === 'string') {
            return new URI(value);
        }
        if (typeof (value as { toString?: () => string }).toString === 'function') {
            return new URI((value as { toString: () => string }).toString());
        }
    } catch {
        return undefined;
    }
    return undefined;
}

/** Find the closest workspace root containing a notebook URI; never crosses scheme or authority. */
export function findNotebookWorkspaceRoot(notebookUri: URI | string | undefined, roots: readonly URI[]): URI | undefined {
    const notebook = normalizeUriOrUndefined(notebookUri);
    if (!notebook || notebook.scheme === 'untitled') {
        return undefined;
    }
    const notebookPath = uriPathString(notebook);
    if (!notebookPath) {
        return undefined;
    }
    let best: URI | undefined;
    let bestLength = -1;
    for (const root of roots) {
        if (!root || root.scheme !== notebook.scheme || root.authority !== notebook.authority) {
            continue;
        }
        const rootPath = uriPathString(root);
        if (!rootPath) {
            continue;
        }
        if (!isPathInsideRoot(notebookPath, rootPath)) {
            continue;
        }
        const length = normalizeRootPath(rootPath).length;
        if (length > bestLength) {
            best = root;
            bestLength = length;
        }
    }
    return best;
}

export interface ResolvedRelativeImagePath {
    readonly ok: true;
    readonly targetUri: URI;
    readonly rootUri: URI;
    readonly canonicalUri: string;
    readonly targetPath: string;
    readonly relativePath: string;
    readonly segments: readonly string[];
}

export type RelativeImagePathResult = ResolvedRelativeImagePath | { readonly ok: false; readonly failure: MarkdownImageFailure };

export function resolveMarkdownRelativeDestination(notebookUri: URI, destinationPath: string, rootUri: URI): RelativeImagePathResult {
    if (!notebookUri || notebookUri.scheme === 'untitled') {
        return {
            ok: false,
            failure: createMarkdownImageFailure('notSaved', 'Save this notebook in a workspace folder to load relative images.')
        };
    }
    if (!rootUri || rootUri.scheme !== notebookUri.scheme || rootUri.authority !== notebookUri.authority) {
        return {
            ok: false,
            failure: createMarkdownImageFailure('outsideWorkspace', 'The image is outside the notebook workspace folder.')
        };
    }
    const notebookPath = uriPathString(notebookUri);
    const rootPath = uriPathString(rootUri);
    if (!notebookPath || !rootPath) {
        return {
            ok: false,
            failure: createMarkdownImageFailure('notSaved', 'Save this notebook in a workspace folder to load relative images.')
        };
    }
    const parsed = parseRelativeImageDestination(destinationPath);
    if (!parsed.ok) {
        return { ok: false, failure: parsed.failure };
    }
    const normalizedRoot = normalizeRootPath(rootPath);
    const notebookSegments = splitRelativePath(notebookPath, normalizedRoot);
    if (!notebookSegments || notebookSegments.length === 0) {
        return { ok: false, failure: createMarkdownImageFailure('outsideWorkspace', 'The notebook is not inside this workspace folder.') };
    }
    const parentSegments = notebookSegments.slice(0, -1);
    const targetSegments = [...parentSegments];
    for (const segment of parsed.segments) {
        if (segment === '.') {
            continue;
        }
        if (segment === '..') {
            if (targetSegments.length === 0) {
                return {
                    ok: false,
                    failure: createMarkdownImageFailure('outsideWorkspace', 'The image path leaves the workspace folder.')
                };
            }
            targetSegments.pop();
            continue;
        }
        targetSegments.push(segment);
    }
    if (targetSegments.length === 0) {
        return { ok: false, failure: createMarkdownImageFailure('notFile', 'Image path must name a file inside the workspace.') };
    }
    const targetPath = joinRootPath(normalizedRoot, targetSegments);
    let targetUri: URI;
    try {
        targetUri = rootUri.withPath(targetPath).withoutQuery().withoutFragment().normalizePath();
    } catch {
        return { ok: false, failure: createMarkdownImageFailure('unsafePath', 'The image path could not be resolved.') };
    }
    const canonicalPath = uriPathString(targetUri);
    if (!canonicalPath || normalizeRootPath(canonicalPath) !== normalizeRootPath(targetPath)) {
        return { ok: false, failure: createMarkdownImageFailure('unsafePath', 'The image path could not be resolved safely.') };
    }
    if (!isPathInsideRoot(canonicalPath, normalizedRoot) || normalizeRootPath(canonicalPath) === normalizedRoot) {
        return { ok: false, failure: createMarkdownImageFailure('outsideWorkspace', 'The image path leaves the workspace folder.') };
    }
    return {
        ok: true,
        targetUri,
        rootUri,
        canonicalUri: targetUri.toString(),
        targetPath: normalizeRootPath(targetPath),
        relativePath: targetSegments.join('/'),
        segments: targetSegments
    };
}

function encodeMarkdownPathSegment(segment: string): string {
    return encodeURIComponent(segment).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function encodeWorkspaceRelativeImagePath(segments: readonly string[]): string {
    return segments.map((segment) => (segment === '..' ? '..' : encodeMarkdownPathSegment(segment))).join('/');
}

export interface WorkspaceImageLinkResult {
    readonly ok: true;
    readonly destination: string;
    readonly relativePath: string;
}

export type WorkspaceImageLinkOutcome = WorkspaceImageLinkResult | { readonly ok: false; readonly failure: MarkdownImageFailure };

export function buildWorkspaceRelativeImageLink(notebookUri: URI, targetUri: URI, rootUri: URI): WorkspaceImageLinkOutcome {
    if (!notebookUri || notebookUri.scheme === 'untitled') {
        return { ok: false, failure: createMarkdownImageFailure('notSaved', 'Save this notebook first to create a stable relative link.') };
    }
    if (
        !rootUri ||
        rootUri.scheme !== notebookUri.scheme ||
        rootUri.authority !== notebookUri.authority ||
        targetUri.scheme !== rootUri.scheme ||
        targetUri.authority !== rootUri.authority
    ) {
        return {
            ok: false,
            failure: createMarkdownImageFailure('outsideWorkspace', 'The selected image is outside the notebook workspace folder.')
        };
    }
    const notebookPath = uriPathString(notebookUri);
    const targetPath = uriPathString(targetUri);
    const rootPath = uriPathString(rootUri);
    if (!notebookPath || !targetPath || !rootPath) {
        return { ok: false, failure: createMarkdownImageFailure('unsafePath', 'The workspace image path could not be resolved.') };
    }
    const normalizedRoot = normalizeRootPath(rootPath);
    const notebookSegments = splitRelativePath(notebookPath, normalizedRoot);
    const targetSegments = splitRelativePath(targetPath, normalizedRoot);
    if (!notebookSegments || notebookSegments.length === 0 || !targetSegments || targetSegments.length === 0) {
        return {
            ok: false,
            failure: createMarkdownImageFailure('outsideWorkspace', 'The selected image is outside the notebook workspace folder.')
        };
    }
    if (normalizeRootPath(targetPath) === normalizedRoot) {
        return { ok: false, failure: createMarkdownImageFailure('notFile', 'Select an image file inside the workspace folder.') };
    }
    const parentSegments = notebookSegments.slice(0, -1);
    let common = 0;
    while (common < parentSegments.length && common < targetSegments.length && parentSegments[common] === targetSegments[common]) {
        common += 1;
    }
    const relativeSegments = [...Array.from({ length: parentSegments.length - common }, () => '..'), ...targetSegments.slice(common)];
    if (relativeSegments.length === 0) {
        return { ok: false, failure: createMarkdownImageFailure('notFile', 'Select an image file inside the workspace folder.') };
    }
    const relativePath = relativeSegments.join('/');
    const destination = encodeWorkspaceRelativeImagePath(relativeSegments);
    const roundTrip = resolveMarkdownRelativeDestination(notebookUri, destination, rootUri);
    if (
        !roundTrip.ok ||
        roundTrip.canonicalUri !== targetUri.normalizePath().toString() ||
        roundTrip.canonicalUri !== targetUri.toString()
    ) {
        const normalizedTarget = rootUri
            .withPath(normalizeRootPath(targetPath))
            .withoutQuery()
            .withoutFragment()
            .normalizePath()
            .toString();
        if (!roundTrip.ok || roundTrip.canonicalUri !== normalizedTarget) {
            return {
                ok: false,
                failure: createMarkdownImageFailure('unsafePath', 'A safe relative link could not be created for this image.')
            };
        }
    }
    return { ok: true, destination, relativePath };
}

export interface WorkspaceImageLinkEvaluation {
    readonly canLink: boolean;
    readonly destination?: string;
    readonly explanation?: string;
}

export function evaluateWorkspaceImageLink(input: {
    readonly notebookUri?: URI | string;
    readonly targetUri: URI;
    readonly roots: readonly URI[];
    readonly workspaceTrusted: boolean;
}): WorkspaceImageLinkEvaluation {
    const notebookUri = normalizeUriOrUndefined(input.notebookUri);
    if (!notebookUri || notebookUri.scheme === 'untitled') {
        return {
            canLink: false,
            explanation:
                'This notebook is untitled. It can embed a copy, but creating a stable relative link requires saving the notebook first.'
        };
    }
    const root = findNotebookWorkspaceRoot(notebookUri, input.roots);
    if (!root) {
        return {
            canLink: false,
            explanation:
                'This notebook is not inside an open workspace folder. It can embed a copy, but linking requires a saved workspace file.'
        };
    }
    if (!input.workspaceTrusted) {
        return { canLink: false, explanation: 'Linking workspace image files requires a trusted workspace.' };
    }
    const link = buildWorkspaceRelativeImageLink(notebookUri, input.targetUri, root);
    if (!link.ok) {
        return {
            canLink: false,
            explanation: 'The selected image is outside the notebook workspace folder. Embed a copy instead.'
        };
    }
    return { canLink: true, destination: link.destination };
}

// ---------------------------------------------------------------------------
// Alt text, attachment keys, metadata merge, budgets and Markdown formatting
// ---------------------------------------------------------------------------

export function basenameFromPath(value: string): string {
    const normalized = (typeof value === 'string' ? value : '').replace(/\\/g, '/');
    const index = normalized.lastIndexOf('/');
    return index >= 0 ? normalized.slice(index + 1) : normalized;
}

export function suggestAltTextFromFilename(filename: string): string {
    const base = basenameFromPath(filename)
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .trim();
    if (!base) {
        return 'Image';
    }
    const dot = base.lastIndexOf('.');
    const stem = dot > 0 ? base.slice(0, dot) : base;
    const normalized = stem.replace(/\s+/g, ' ').trim();
    const value = normalized.length > 0 ? normalized : base;
    const chars = Array.from(value);
    return chars.length > 120 ? chars.slice(0, 120).join('').trim() : value;
}

export function attachmentExtensionForMime(mime: string): '.png' | '.jpg' {
    return mime === 'image/jpeg' ? '.jpg' : '.png';
}

export function suggestedAttachmentKey(filename: string, mime: 'image/png' | 'image/jpeg'): string {
    const base = basenameFromPath(filename);
    const extension = attachmentExtensionForMime(mime);
    const dot = base.lastIndexOf('.');
    let stem = dot > 0 ? base.slice(0, dot) : base;
    stem = stem
        .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, '-')
        .replace(/[. ]+$/g, '')
        .trim();
    if (!stem || stem === '.' || stem === '..') {
        stem = 'image';
    }
    const characters = Array.from(stem);
    if (characters.length > MAX_ATTACHMENT_STEM_LENGTH) {
        stem = characters.slice(0, MAX_ATTACHMENT_STEM_LENGTH).join('').trim();
    }
    if (!stem) {
        stem = 'image';
    }
    return `${stem}${extension}`;
}

export interface AttachmentKeyResult {
    readonly key: string;
    readonly reuse: boolean;
}

export function createUniqueAttachmentKey(
    existingAttachments: unknown,
    filename: string,
    mime: 'image/png' | 'image/jpeg',
    base64: string
): AttachmentKeyResult {
    const attachments = isPlainObject(existingAttachments) ? existingAttachments : {};
    for (const key of Object.keys(attachments)) {
        const bundle = attachments[key];
        if (!isPlainObject(bundle)) {
            continue;
        }
        if (ownMimeValue(bundle, mime) === base64) {
            return { key, reuse: true };
        }
    }
    const baseKey = suggestedAttachmentKey(filename, mime);
    if (!hasOwn(attachments, baseKey)) {
        return { key: baseKey, reuse: false };
    }
    const extension = attachmentExtensionForMime(mime);
    const stem = baseKey.slice(0, -extension.length);
    for (let suffix = 2; suffix < 100000; suffix += 1) {
        const candidate = `${stem}-${suffix}${extension}`;
        if (!hasOwn(attachments, candidate)) {
            return { key: candidate, reuse: false };
        }
    }
    const fallbackStem = `${stem}-${hashText(base64).slice(0, 12)}`;
    for (let suffix = 1; suffix < 100000; suffix += 1) {
        const candidate = suffix === 1 ? `${fallbackStem}${extension}` : `${fallbackStem}-${suffix}${extension}`;
        if (!hasOwn(attachments, candidate)) {
            return { key: candidate, reuse: false };
        }
    }
    throw new Error('No unique attachment key available');
}

export interface AttachmentBudgetLimits {
    readonly maxCellAttachmentBytes: number;
    readonly maxDocumentAttachmentBytes: number;
}

export type AttachmentBudgetResult =
    | {
          readonly ok: true;
          readonly updatedCellAttachments: Record<string, unknown>;
          readonly cellBytes: number;
          readonly documentBytes: number;
      }
    | {
          readonly ok: false;
          readonly reason: 'cellBudget' | 'documentBudget' | 'malformedAttachment';
          readonly message: string;
      };

export interface AttachmentBudgetInput {
    readonly existingCellAttachments: unknown;
    readonly newKey: string;
    readonly mime: 'image/png' | 'image/jpeg';
    readonly base64: string;
    readonly otherCellAttachments?: readonly unknown[];
    readonly limits?: Partial<AttachmentBudgetLimits>;
}

export function checkAttachmentBudgets(input: AttachmentBudgetInput): AttachmentBudgetResult {
    const existing = input.existingCellAttachments;
    if (existing !== undefined && existing !== null && !isPlainObject(existing)) {
        return {
            ok: false,
            reason: 'malformedAttachment',
            message: 'This cell has malformed attachments metadata; the image was not inserted.'
        };
    }
    const updated: Record<string, unknown> = {};
    for (const key of Object.keys((existing ?? {}) as Record<string, unknown>)) {
        setOwnValue(updated, key, (existing as Record<string, unknown>)[key]);
    }
    const bundle: Record<string, unknown> = {};
    setOwnValue(bundle, input.mime, input.base64);
    setOwnValue(updated, input.newKey, bundle);
    const cellBytes = serializedByteLength(updated);
    const maxCellBytes = input.limits?.maxCellAttachmentBytes ?? NOTEBOOK_MARKDOWN_IMAGE_LIMITS.maxCellAttachmentBytes;
    const maxDocumentBytes = input.limits?.maxDocumentAttachmentBytes ?? NOTEBOOK_MARKDOWN_IMAGE_LIMITS.maxDocumentAttachmentBytes;
    if (!Number.isFinite(cellBytes) || cellBytes > maxCellBytes) {
        return {
            ok: false,
            reason: 'cellBudget',
            message: 'Attachments in this cell would exceed the 16 MiB limit.'
        };
    }
    let otherBytes = 0;
    for (const attachments of input.otherCellAttachments ?? []) {
        if (attachments === undefined || attachments === null) {
            continue;
        }
        const measured = serializedByteLength(attachments);
        if (!Number.isFinite(measured)) {
            return {
                ok: false,
                reason: 'malformedAttachment',
                message: 'Notebook attachments metadata could not be measured; the image was not inserted.'
            };
        }
        otherBytes += measured;
    }
    const documentBytes = otherBytes + cellBytes;
    if (!Number.isFinite(documentBytes) || documentBytes > maxDocumentBytes) {
        return {
            ok: false,
            reason: 'documentBudget',
            message: 'Embedded attachments in this notebook would exceed the 64 MiB limit.'
        };
    }
    return { ok: true, updatedCellAttachments: updated, cellBytes, documentBytes };
}

export interface EmbeddedImageMetadataResult {
    readonly ok: true;
    readonly metadata: NotebookCellMetadata;
    readonly key: string;
    readonly reusedExistingAttachment: boolean;
}

export function prepareEmbeddedImageMetadata(input: {
    readonly metadata: unknown;
    readonly filename: string;
    readonly mime: 'image/png' | 'image/jpeg';
    readonly base64: string;
    readonly otherCellAttachments?: readonly unknown[];
    readonly limits?: Partial<AttachmentBudgetLimits>;
}): EmbeddedImageMetadataResult | { readonly ok: false; readonly message: string } {
    if (input.metadata !== undefined && input.metadata !== null && !isPlainObject(input.metadata)) {
        return { ok: false, message: 'This cell has malformed metadata; the image was not inserted.' };
    }
    const metadataRecord: Record<string, unknown> = isPlainObject(input.metadata) ? input.metadata : {};
    const existingAttachments = hasOwn(metadataRecord, 'attachments') ? metadataRecord.attachments : undefined;
    if (existingAttachments !== undefined && existingAttachments !== null && !isPlainObject(existingAttachments)) {
        return { ok: false, message: 'This cell has malformed attachments metadata; the image was not inserted.' };
    }
    let keyResult: AttachmentKeyResult;
    try {
        keyResult = createUniqueAttachmentKey(existingAttachments, input.filename, input.mime, input.base64);
    } catch {
        return { ok: false, message: 'A unique attachment name could not be created; the image was not inserted.' };
    }
    const clonedMetadata = cloneMetadataValue(metadataRecord) as NotebookCellMetadata;
    if (keyResult.reuse) {
        return { ok: true, metadata: clonedMetadata, key: keyResult.key, reusedExistingAttachment: true };
    }
    const budget = checkAttachmentBudgets({
        existingCellAttachments: existingAttachments,
        newKey: keyResult.key,
        mime: input.mime,
        base64: input.base64,
        otherCellAttachments: input.otherCellAttachments,
        limits: input.limits
    });
    if (!budget.ok) {
        return { ok: false, message: budget.message };
    }
    setOwnValue(clonedMetadata as unknown as Record<string, unknown>, 'attachments', budget.updatedCellAttachments);
    return { ok: true, metadata: clonedMetadata, key: keyResult.key, reusedExistingAttachment: false };
}

export function escapeMarkdownImageAlt(alt: string): string {
    const singleLine = (typeof alt === 'string' ? alt : '').replace(/\r\n|\r|\n/g, ' ').slice(0, MAX_ALT_LENGTH);
    return singleLine.replace(/\\/g, '\\\\').replace(/\[/g, '\\[').replace(/\]/g, '\\]');
}

export function encodeAttachmentDestination(key: string): string {
    const encoded = encodeURIComponent(key).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
    return `attachment:${encoded}`;
}

export function formatMarkdownImageMarkdown(alt: string, destination: string): string {
    return `![${escapeMarkdownImageAlt(alt)}](${destination})`;
}

export function formatByteSize(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes < 0) {
        return '0 B';
    }
    if (bytes < 1024) {
        return `${bytes} B`;
    }
    if (bytes < 1024 * 1024) {
        return `${(bytes / 1024).toFixed(1)} KiB`;
    }
    return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

// ---------------------------------------------------------------------------
// Edit capture, revalidation and single grouped Replace edit construction
// ---------------------------------------------------------------------------

export interface MarkdownImageSelectionSnapshot {
    readonly startLineNumber: number;
    readonly startColumn: number;
    readonly endLineNumber: number;
    readonly endColumn: number;
    readonly startOffset: number;
    readonly endOffset: number;
}

export interface MarkdownImageTextModelLike {
    getValue(): string;
    getOffsetAt(position: { readonly lineNumber: number; readonly column: number }): number;
    getPositionAt?(offset: number): { readonly lineNumber: number; readonly column: number };
    isDisposed?(): boolean;
}

export interface MarkdownImageEditorControlLike {
    getModel(): MarkdownImageTextModelLike | null;
    getSelection(): {
        readonly startLineNumber: number;
        readonly startColumn: number;
        readonly endLineNumber: number;
        readonly endColumn: number;
    } | null;
    isDisposed?(): boolean;
}

export interface MarkdownImageEditCapture {
    readonly model: NotebookModel;
    readonly cell: NotebookCellModel;
    readonly cellIndex: number;
    readonly source: string;
    readonly metadataSignature: string;
    readonly notebookUriKey: string;
    readonly selection: MarkdownImageSelectionSnapshot;
    readonly editor: MarkdownImageEditorControlLike;
    readonly textModel: MarkdownImageTextModelLike;
    readonly editorValue: string;
}

export interface MarkdownImageCaptureFailure {
    readonly ok: false;
    readonly reason: 'unavailable' | 'readOnly' | 'missingCell' | 'stale';
    readonly message: string;
}

export type MarkdownImageCaptureResult = { readonly ok: true; readonly capture: MarkdownImageEditCapture } | MarkdownImageCaptureFailure;

function readCellSource(cell: NotebookCellModel | undefined): string | undefined {
    if (!cell) {
        return undefined;
    }
    try {
        const data = cell.getData?.();
        if (data && typeof data.source === 'string') {
            return data.source;
        }
    } catch {
        // fall through to text/source properties
    }
    const candidate = cell as unknown as { text?: unknown; source?: unknown };
    if (typeof candidate.text === 'string') {
        return candidate.text;
    }
    return typeof candidate.source === 'string' ? candidate.source : undefined;
}

export function serializeMetadataSignature(metadata: unknown): string | undefined {
    try {
        return JSON.stringify(metadata ?? {});
    } catch {
        return undefined;
    }
}

function isModelReadOnly(model: NotebookModel | undefined): boolean {
    return Boolean(model && (model as unknown as { readOnly?: unknown }).readOnly === true);
}

function isModelDisposed(model: NotebookModel | undefined): boolean {
    if (!model) {
        return true;
    }
    const candidate = model as unknown as { modelDisposed?: unknown; isDisposed?: () => boolean };
    if (candidate.modelDisposed === true) {
        return true;
    }
    try {
        return typeof candidate.isDisposed === 'function' && candidate.isDisposed() === true;
    } catch {
        return false;
    }
}

function isCellDisposed(cell: NotebookCellModel | undefined): boolean {
    if (!cell) {
        return true;
    }
    const candidate = cell as unknown as { cellDisposed?: unknown; disposed?: unknown; isDisposed?: () => boolean };
    if (candidate.cellDisposed === true || candidate.disposed === true) {
        return true;
    }
    try {
        return typeof candidate.isDisposed === 'function' && candidate.isDisposed() === true;
    } catch {
        return false;
    }
}

function modelCells(model: NotebookModel | undefined): readonly NotebookCellModel[] {
    if (!model) {
        return [];
    }
    const cells = (model as unknown as { cells?: readonly NotebookCellModel[] }).cells;
    return Array.isArray(cells) ? cells : [];
}

function notebookUriKeyOf(model: NotebookModel | undefined): string {
    try {
        return model?.uri?.toString?.() ?? '';
    } catch {
        return '';
    }
}

function normalizeSelection(
    editor: MarkdownImageEditorControlLike,
    textModel: MarkdownImageTextModelLike
): MarkdownImageSelectionSnapshot | undefined {
    const selection = editor.getSelection();
    if (!selection) {
        return undefined;
    }
    const start = { lineNumber: selection.startLineNumber, column: selection.startColumn };
    const end = { lineNumber: selection.endLineNumber, column: selection.endColumn };
    if (
        !Number.isInteger(start.lineNumber) ||
        !Number.isInteger(start.column) ||
        !Number.isInteger(end.lineNumber) ||
        !Number.isInteger(end.column) ||
        start.lineNumber < 1 ||
        start.column < 1 ||
        end.lineNumber < 1 ||
        end.column < 1
    ) {
        return undefined;
    }
    let startOffset: number;
    let endOffset: number;
    try {
        startOffset = textModel.getOffsetAt(start);
        endOffset = textModel.getOffsetAt(end);
    } catch {
        return undefined;
    }
    if (!Number.isInteger(startOffset) || !Number.isInteger(endOffset) || startOffset < 0 || endOffset < 0) {
        return undefined;
    }
    if (startOffset <= endOffset) {
        return {
            startLineNumber: start.lineNumber,
            startColumn: start.column,
            endLineNumber: end.lineNumber,
            endColumn: end.column,
            startOffset,
            endOffset
        };
    }
    return {
        startLineNumber: end.lineNumber,
        startColumn: end.column,
        endLineNumber: start.lineNumber,
        endColumn: start.column,
        startOffset: endOffset,
        endOffset: startOffset
    };
}

export function captureMarkdownImageEditTarget(
    model: NotebookModel | undefined,
    cell: NotebookCellModel | undefined,
    editor: MarkdownImageEditorControlLike | undefined
): MarkdownImageCaptureResult {
    if (isModelDisposed(model) || isCellDisposed(cell) || !editor) {
        return { ok: false, reason: 'unavailable', message: 'Open the Markdown cell editor to insert an image.' };
    }
    if (isModelReadOnly(model)) {
        return { ok: false, reason: 'readOnly', message: 'This notebook is read-only.' };
    }
    if ((cell as unknown as { isTextModelWritable?: unknown }).isTextModelWritable === false) {
        return { ok: false, reason: 'readOnly', message: 'This cell is read-only.' };
    }
    const cells = modelCells(model);
    const cellIndex = cells.indexOf(cell!);
    if (cellIndex < 0) {
        return { ok: false, reason: 'missingCell', message: 'This cell is no longer in the notebook.' };
    }
    try {
        if (editor.isDisposed?.() === true) {
            return { ok: false, reason: 'unavailable', message: 'The Markdown editor is no longer available.' };
        }
    } catch {
        return { ok: false, reason: 'unavailable', message: 'The Markdown editor is no longer available.' };
    }
    let textModel: MarkdownImageTextModelLike | null;
    try {
        textModel = editor.getModel();
        if (!textModel || textModel.isDisposed?.() === true) {
            return { ok: false, reason: 'unavailable', message: 'The Markdown editor is no longer available.' };
        }
    } catch {
        return { ok: false, reason: 'unavailable', message: 'The Markdown editor is no longer available.' };
    }
    const cellSource = readCellSource(cell);
    let editorValue: string;
    try {
        editorValue = textModel.getValue();
    } catch {
        return { ok: false, reason: 'unavailable', message: 'The Markdown source could not be read.' };
    }
    const source = cellSource ?? editorValue;
    if (cellSource === undefined || editorValue !== cellSource) {
        return { ok: false, reason: 'unavailable', message: 'The Markdown source is not ready yet.' };
    }
    const metadataSignature = cell ? serializeMetadataSignature((cell as unknown as { metadata?: unknown }).metadata) : undefined;
    if (metadataSignature === undefined) {
        return { ok: false, reason: 'unavailable', message: 'This cell metadata could not be verified.' };
    }
    const selection = normalizeSelection(editor, textModel);
    if (!selection || selection.endOffset > source.length) {
        return { ok: false, reason: 'unavailable', message: 'Place the cursor in the Markdown source before inserting an image.' };
    }
    return {
        ok: true,
        capture: {
            model: model!,
            cell: cell!,
            cellIndex,
            source,
            metadataSignature,
            notebookUriKey: notebookUriKeyOf(model),
            selection,
            editor,
            textModel,
            editorValue
        }
    };
}

export function validateMarkdownImageEditTarget(capture: MarkdownImageEditCapture): { readonly ok: true } | MarkdownImageCaptureFailure {
    if (isModelDisposed(capture.model)) {
        return { ok: false, reason: 'stale', message: 'The notebook was closed before the image was inserted. Nothing was inserted.' };
    }
    if (isModelReadOnly(capture.model)) {
        return { ok: false, reason: 'readOnly', message: 'This notebook is read-only.' };
    }
    if (isCellDisposed(capture.cell)) {
        return { ok: false, reason: 'stale', message: 'The cell changed before the image was inserted. Nothing was inserted.' };
    }
    const cells = modelCells(capture.model);
    if (cells.indexOf(capture.cell) !== capture.cellIndex || cells[capture.cellIndex] !== capture.cell) {
        return { ok: false, reason: 'stale', message: 'The cell moved or changed before the image was inserted. Nothing was inserted.' };
    }
    if ((capture.cell as unknown as { isTextModelWritable?: unknown }).isTextModelWritable === false) {
        return { ok: false, reason: 'readOnly', message: 'This cell is read-only.' };
    }
    if (notebookUriKeyOf(capture.model) !== capture.notebookUriKey) {
        return { ok: false, reason: 'stale', message: 'The notebook changed before the image was inserted. Nothing was inserted.' };
    }
    const currentSource = readCellSource(capture.cell);
    if (currentSource !== capture.source) {
        return { ok: false, reason: 'stale', message: 'The cell changed before the image was inserted. Nothing was inserted.' };
    }
    const currentMetadataSignature = serializeMetadataSignature((capture.cell as unknown as { metadata?: unknown }).metadata);
    if (currentMetadataSignature === undefined || currentMetadataSignature !== capture.metadataSignature) {
        return { ok: false, reason: 'stale', message: 'The cell metadata changed before the image was inserted. Nothing was inserted.' };
    }
    try {
        if (capture.editor.isDisposed?.() === true || capture.textModel.isDisposed?.() === true) {
            return {
                ok: false,
                reason: 'stale',
                message: 'The Markdown editor closed before the image was inserted. Nothing was inserted.'
            };
        }
        const currentModel = capture.editor.getModel();
        if (currentModel !== capture.textModel) {
            return {
                ok: false,
                reason: 'stale',
                message: 'The Markdown editor changed before the image was inserted. Nothing was inserted.'
            };
        }
        if (currentModel.getValue() !== capture.source || capture.editorValue !== capture.source) {
            return {
                ok: false,
                reason: 'stale',
                message: 'The Markdown source changed before the image was inserted. Nothing was inserted.'
            };
        }
        const currentSelection = normalizeSelection(capture.editor, capture.textModel);
        if (
            !currentSelection ||
            currentSelection.startOffset !== capture.selection.startOffset ||
            currentSelection.endOffset !== capture.selection.endOffset ||
            currentSelection.startLineNumber !== capture.selection.startLineNumber ||
            currentSelection.startColumn !== capture.selection.startColumn ||
            currentSelection.endLineNumber !== capture.selection.endLineNumber ||
            currentSelection.endColumn !== capture.selection.endColumn
        ) {
            return { ok: false, reason: 'stale', message: 'The selection changed before the image was inserted. Nothing was inserted.' };
        }
    } catch {
        return { ok: false, reason: 'stale', message: 'The Markdown editor changed before the image was inserted. Nothing was inserted.' };
    }
    return { ok: true };
}

export function readCellDataSnapshot(cell: NotebookCellModel): CellData | undefined {
    try {
        const data = cell.getData?.();
        if (data && typeof data === 'object') {
            return data;
        }
    } catch {
        // ignore and construct fallback below
    }
    const source = readCellSource(cell);
    if (source === undefined) {
        return undefined;
    }
    const candidate = cell as unknown as {
        cellKind?: CellData['cellKind'];
        language?: string;
        outputs?: CellData['outputs'];
        metadata?: NotebookCellMetadata;
        internalMetadata?: CellData['internalMetadata'];
        collapseState?: CellData['collapseState'];
    };
    return {
        cellKind: candidate.cellKind as CellData['cellKind'],
        language: candidate.language ?? 'markdown',
        source,
        outputs: candidate.outputs ?? [],
        metadata: candidate.metadata ?? {},
        internalMetadata: candidate.internalMetadata ?? {},
        ...(candidate.collapseState !== undefined ? { collapseState: candidate.collapseState } : {})
    };
}

export interface MarkdownImageEmbedPlan {
    readonly mode: 'embed';
    readonly alt: string;
    readonly filename: string;
    readonly mime: 'image/png' | 'image/jpeg';
    readonly base64: string;
    readonly byteLength?: number;
}

export interface MarkdownImageLinkPlan {
    readonly mode: 'link';
    readonly alt: string;
    readonly destination: string;
}

export type MarkdownImageInsertionPlan = MarkdownImageEmbedPlan | MarkdownImageLinkPlan;

export type MarkdownImageInsertionOutcome =
    | {
          readonly ok: true;
          readonly mode: 'embed' | 'link';
          readonly source: string;
          readonly attachmentKey?: string;
          readonly reusedAttachment?: boolean;
      }
    | { readonly ok: false; readonly reason: string; readonly message: string };

export function buildMarkdownImageCellData(cellData: CellData, source: string, metadata: NotebookCellMetadata): CellData {
    return {
        ...cellData,
        source,
        metadata,
        outputs: cellData.outputs,
        internalMetadata: cellData.internalMetadata,
        ...(cellData.collapseState !== undefined ? { collapseState: cellData.collapseState } : {})
    };
}

export function buildMarkdownImageReplaceEdit(
    index: number,
    cellData: CellData
): { readonly editType: CellEditType.Replace; readonly index: number; readonly count: 1; readonly cells: CellData[] } {
    return {
        editType: CellEditType.Replace,
        index,
        count: 1,
        cells: [cellData]
    };
}

/**
 * Revalidate the captured target synchronously, then apply one grouped
 * Replace edit with undo/redo. Nothing is mutated when validation fails.
 */
export function applyMarkdownImageInsertion(
    capture: MarkdownImageEditCapture,
    plan: MarkdownImageInsertionPlan
): MarkdownImageInsertionOutcome {
    const targetCheck = validateMarkdownImageEditTarget(capture);
    if (!targetCheck.ok) {
        return { ok: false, reason: targetCheck.reason, message: targetCheck.message };
    }
    if (!plan || typeof plan !== 'object' || (plan.mode !== 'embed' && plan.mode !== 'link')) {
        return { ok: false, reason: 'invalid', message: 'The image insertion request is invalid.' };
    }
    const cellData = readCellDataSnapshot(capture.cell);
    if (!cellData) {
        return { ok: false, reason: 'stale', message: 'The cell could not be read; nothing was inserted.' };
    }
    const selection = capture.selection;
    if (
        !Number.isInteger(selection.startOffset) ||
        !Number.isInteger(selection.endOffset) ||
        selection.startOffset < 0 ||
        selection.endOffset < selection.startOffset ||
        selection.endOffset > capture.source.length
    ) {
        return { ok: false, reason: 'stale', message: 'The insertion point is invalid; nothing was inserted.' };
    }
    const alt = typeof plan.alt === 'string' ? plan.alt : '';
    let nextSource: string;
    let metadata: NotebookCellMetadata;
    let attachmentKey: string | undefined;
    let reusedAttachment: boolean | undefined;
    if (plan.mode === 'link') {
        if (typeof plan.destination !== 'string' || plan.destination.length === 0) {
            return { ok: false, reason: 'invalid', message: 'The image link destination is invalid.' };
        }
        const parsed = parseRelativeImageDestination(plan.destination);
        if (!parsed.ok) {
            return { ok: false, reason: parsed.failure.reason, message: parsed.failure.message };
        }
        const markdown = formatMarkdownImageMarkdown(alt, plan.destination);
        nextSource = capture.source.slice(0, selection.startOffset) + markdown + capture.source.slice(selection.endOffset);
        metadata = cloneMetadataValue(cellData.metadata ?? {}) as NotebookCellMetadata;
    } else {
        if (plan.mime !== 'image/png' && plan.mime !== 'image/jpeg') {
            return { ok: false, reason: 'unsupported', message: 'Only PNG and JPEG images are supported.' };
        }
        const validated = validateBase64Raster(plan.mime, plan.base64);
        if (!validated.ok) {
            return { ok: false, reason: validated.reason, message: validated.message };
        }
        if (plan.byteLength !== undefined && plan.byteLength !== validated.descriptor.byteLength) {
            return { ok: false, reason: 'invalid', message: 'Image size validation failed; nothing was inserted.' };
        }
        const cells = modelCells(capture.model);
        const otherCellAttachments: unknown[] = [];
        for (let index = 0; index < cells.length; index += 1) {
            if (index === capture.cellIndex) {
                continue;
            }
            nonContextCellAttachments(cells[index], otherCellAttachments);
        }
        const prepared = prepareEmbeddedImageMetadata({
            metadata: cellData.metadata,
            filename: typeof plan.filename === 'string' && plan.filename.length > 0 ? plan.filename : 'image',
            mime: plan.mime,
            base64: plan.base64,
            otherCellAttachments
        });
        if (!prepared.ok) {
            return { ok: false, reason: 'budget', message: prepared.message };
        }
        const destination = encodeAttachmentDestination(prepared.key);
        const markdown = formatMarkdownImageMarkdown(alt, destination);
        nextSource = capture.source.slice(0, selection.startOffset) + markdown + capture.source.slice(selection.endOffset);
        metadata = prepared.metadata;
        attachmentKey = prepared.key;
        reusedAttachment = prepared.reusedExistingAttachment;
    }
    const nextCellData = buildMarkdownImageCellData(cellData, nextSource, metadata);
    const edit = buildMarkdownImageReplaceEdit(capture.cellIndex, nextCellData);
    try {
        capture.model.applyEdits([edit], true);
    } catch {
        return { ok: false, reason: 'applyFailed', message: 'The notebook rejected the image insertion. Nothing was inserted.' };
    }
    return {
        ok: true,
        mode: plan.mode,
        source: nextSource,
        ...(attachmentKey !== undefined ? { attachmentKey } : {}),
        ...(reusedAttachment !== undefined ? { reusedAttachment } : {})
    };
}

function nonContextCellAttachments(cell: NotebookCellModel | undefined, target: unknown[]): void {
    if (!cell) {
        return;
    }
    try {
        const metadata = (cell as unknown as { metadata?: unknown }).metadata;
        if (metadata && typeof metadata === 'object' && hasOwn(metadata as object, 'attachments')) {
            const attachments = (metadata as Record<string, unknown>).attachments;
            if (attachments !== undefined && attachments !== null) {
                target.push(attachments);
            }
        }
    } catch {
        // Ignore malformed neighboring metadata; the budget check measures what it can.
    }
}
