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
 * Explicit local CSV ingestion for Reference comparison.
 *
 * Only a user-chosen File-like value is accepted. No workspace paths, network
 * requests, drag-and-drop or directory imports are supported. The original
 * bytes are read once, hashed with the platform SHA-256 API and parsed through
 * the shared CSV parser; the File object and byte buffer are then discarded.
 *
 * @module nuke-notebook/browser/results/reference
 */

import { parseReferenceCsv } from './reference-csv';
import { REFERENCE_CSV_LIMITS, REFERENCE_TEXT_LIMITS } from './reference-types';
import type { Issue, Outcome, ParsedCsv } from './reference-types';

/** Minimal browser/Electron-safe shape of an explicitly chosen local file. */
export interface LocalFileLike {
    readonly name: string;
    readonly size: number;
    arrayBuffer(): Promise<ArrayBuffer>;
}

/** Platform digest surface. Only SHA-256 through `subtle.digest` is used. */
export interface SubtleDigestLike {
    digest?(algorithm: string, data: BufferSource): Promise<ArrayBuffer>;
}

export type ReferenceCsvDigest =
    Readonly<{ readonly available: true; readonly full: string; readonly short: string }> | Readonly<{ readonly available: false }>;

export type ReferenceCsvParser = (bytes: Uint8Array, options: { readonly leadingComments: boolean }) => Outcome<ParsedCsv>;

export interface ReadReferenceCsvOptions {
    /** Confirmed workspace trust is required before any file bytes are read. */
    readonly workspaceTrusted: boolean;
    /** Explicitly opt into leading `#` comment lines before the header. */
    readonly leadingComments?: boolean;
    /** Shared CSV parser; defaults to the reference CSV parser. */
    readonly parseCsv?: ReferenceCsvParser;
    /** Override the platform subtle API; `null` forces the unavailable state. */
    readonly subtle?: SubtleDigestLike | null;
}

export type ReferenceSourceErrorCode = 'untrusted' | 'invalid-file' | 'oversize' | 'read-failed' | 'invalid-csv';

export interface ReferenceSourceError {
    readonly code: ReferenceSourceErrorCode;
    readonly message: string;
    readonly issues?: readonly Issue[];
    readonly omitted?: number;
}

/** Parsed local CSV plus display-safe provenance. No File or raw bytes are retained. */
export interface ReferenceCsvSnapshot {
    readonly label: string;
    readonly byteLength: number;
    readonly leadingComments: boolean;
    readonly digest: ReferenceCsvDigest;
    readonly parsed: ParsedCsv;
}

export type ReferenceCsvReadOutcome =
    | Readonly<{ readonly ok: true; readonly value: ReferenceCsvSnapshot }>
    | Readonly<{ readonly ok: false; readonly error: ReferenceSourceError }>;

export const REFERENCE_DIGEST_UNAVAILABLE_MESSAGE =
    'SHA-256 is unavailable in this host, so local CSV provenance cannot be established. The file cannot be used as a comparison source.';

const MAX_LABEL_CODE_POINTS = REFERENCE_TEXT_LIMITS.maxLabel;
const UNSAFE_LABEL_CHARS = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/**
 * Display-only basename for a chosen local file. Never returns a path, URL
 * scheme, control character or direction override.
 */
export function localCsvDisplayLabel(name: unknown): string {
    if (typeof name !== 'string') {
        return 'Local CSV file';
    }
    const normalized = name.replace(/\\/g, '/');
    const basename = normalized.slice(normalized.lastIndexOf('/') + 1);
    const cleaned = basename.replace(UNSAFE_LABEL_CHARS, ' ').replace(/\s+/g, ' ').trim();
    if (!cleaned || cleaned === '.' || cleaned === '..') {
        return 'Local CSV file';
    }
    const codePoints = Array.from(cleaned);
    return codePoints.length > MAX_LABEL_CODE_POINTS ? codePoints.slice(0, MAX_LABEL_CODE_POINTS).join('') : cleaned;
}

function fail(
    code: ReferenceSourceErrorCode,
    message: string,
    extra: Pick<ReferenceSourceError, 'issues' | 'omitted'> = {}
): ReferenceCsvReadOutcome {
    return Object.freeze({
        ok: false as const,
        error: Object.freeze({
            code,
            message,
            ...(extra.issues ? { issues: extra.issues } : {}),
            ...(extra.omitted !== undefined ? { omitted: extra.omitted } : {})
        })
    });
}

function toHex(bytes: Uint8Array): string {
    let hex = '';
    for (let index = 0; index < bytes.length; index += 1) {
        hex += bytes[index].toString(16).padStart(2, '0');
    }
    return hex;
}

function resolveSubtle(override: ReadReferenceCsvOptions['subtle']): SubtleDigestLike | undefined {
    if (override === null) {
        return undefined;
    }
    if (override !== undefined) {
        return override;
    }
    const globalCrypto = (globalThis as { crypto?: { subtle?: SubtleDigestLike } }).crypto;
    return globalCrypto?.subtle;
}

async function computeSha256(bytes: Uint8Array, subtle: SubtleDigestLike | undefined): Promise<ReferenceCsvDigest> {
    if (!subtle || typeof subtle.digest !== 'function') {
        return Object.freeze({ available: false });
    }
    try {
        const result = await subtle.digest.call(subtle, 'SHA-256', bytes as unknown as BufferSource);
        if (!(result instanceof ArrayBuffer) || result.byteLength !== 32) {
            return Object.freeze({ available: false });
        }
        const full = toHex(new Uint8Array(result));
        return Object.freeze({
            available: true,
            full,
            short: full.slice(0, REFERENCE_TEXT_LIMITS.shortDigestLength)
        });
    } catch {
        return Object.freeze({ available: false });
    }
}

function isFileLike(candidate: unknown): candidate is LocalFileLike {
    if (!candidate || typeof candidate !== 'object') {
        return false;
    }
    const file = candidate as Partial<LocalFileLike>;
    return (
        typeof file.name === 'string' &&
        typeof file.size === 'number' &&
        Number.isFinite(file.size) &&
        file.size >= 0 &&
        typeof file.arrayBuffer === 'function'
    );
}

/**
 * Read one explicitly chosen local CSV file.
 *
 * The 1 MiB cap is enforced against `File.size` before reading and against the
 * actual byte length afterwards. Trust is checked before any read. A missing
 * Web Crypto `subtle.digest` produces an explicit `digest.available: false`
 * state; callers must fail closed instead of omitting provenance.
 */
export async function readReferenceCsv(file: LocalFileLike, options: ReadReferenceCsvOptions): Promise<ReferenceCsvReadOutcome> {
    if (options?.workspaceTrusted !== true) {
        return fail('untrusted', 'Workspace trust is required before reading a local CSV file.');
    }
    if (!isFileLike(file)) {
        return fail('invalid-file', 'The chosen file is not a readable local CSV file.');
    }
    if (file.size > REFERENCE_CSV_LIMITS.maxBytes) {
        return fail('oversize', `CSV files are limited to 1 MiB (${REFERENCE_CSV_LIMITS.maxBytes} bytes). This file was not read.`);
    }
    let raw: ArrayBuffer;
    try {
        raw = await file.arrayBuffer();
    } catch {
        return fail('read-failed', 'The selected file could not be read. Choose the file again.');
    }
    let bytes: Uint8Array;
    try {
        if (raw instanceof Uint8Array) {
            bytes = raw;
        } else if (raw instanceof ArrayBuffer) {
            bytes = new Uint8Array(raw);
        } else if (ArrayBuffer.isView(raw)) {
            const view = raw as ArrayBufferView;
            bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
        } else {
            return fail('read-failed', 'The selected file could not be read. Choose the file again.');
        }
    } catch {
        return fail('read-failed', 'The selected file could not be read. Choose the file again.');
    }
    try {
        if (bytes.byteLength > REFERENCE_CSV_LIMITS.maxBytes) {
            return fail('oversize', `The selected file exceeds the 1 MiB (${REFERENCE_CSV_LIMITS.maxBytes} bytes) CSV limit.`);
        }
        const parseCsv = typeof options.parseCsv === 'function' ? options.parseCsv : parseReferenceCsv;
        let outcome: Outcome<ParsedCsv>;
        try {
            outcome = parseCsv(bytes, { leadingComments: options.leadingComments === true });
        } catch {
            return fail('invalid-csv', 'The selected CSV could not be parsed.');
        }
        if (!outcome.ok) {
            const first = outcome.issues[0];
            const message = first ? `This CSV file cannot be used: ${first.message}` : 'This CSV file cannot be used.';
            return fail('invalid-csv', message, {
                ...(outcome.issues.length > 0 ? { issues: outcome.issues } : {}),
                ...(outcome.omitted > 0 ? { omitted: outcome.omitted } : {})
            });
        }
        const digest = await computeSha256(bytes, resolveSubtle(options.subtle));
        const value: ReferenceCsvSnapshot = Object.freeze({
            label: localCsvDisplayLabel(file.name),
            byteLength: bytes.byteLength,
            leadingComments: options.leadingComments === true,
            digest,
            parsed: outcome.value
        });
        return Object.freeze({ ok: true as const, value });
    } finally {
        // Drop the retained bytes; the returned snapshot holds only display-safe text.
        bytes.fill(0);
    }
}
