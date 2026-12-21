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
 * Pure bounded MRU for recently opened CAD models.
 *
 * Stores versioned URI records only: no file contents, thumbnails, paths
 * from the document, or credentials. Identity is the canonical URI —
 * scheme and host normalized, percent-encodings normalized, drive letter
 * upper-cased — while path case is preserved (POSIX providers are
 * case-sensitive; paths are never lower-cased wholesale). Unsupported
 * schemes, credentials, queries, fragments, and unsupported extensions
 * are rejected.
 *
 * @module nuke-cad/browser/document
 */

/** On-disk snapshot version for the recent-models list. */
export const RECENT_MODELS_VERSION = 1;

/** Maximum number of recent models kept, newest first. */
export const MAX_RECENT_MODELS = 5;

/** One recent model: a canonical URI, nothing else. */
export interface RecentModelEntry {
    readonly uri: string;
}

/** Versioned persisted shape of the recent-models list. */
export interface RecentModelsSnapshot {
    readonly version: typeof RECENT_MODELS_VERSION;
    readonly entries: readonly RecentModelEntry[];
}

/** Model formats a recent entry may name (already canonicalized). */
export type RecentModelFormat = 'nuke-cad' | 'step' | 'brep' | 'script';

const SUPPORTED_SCHEMES: ReadonlySet<string> = new Set(['file', 'vscode-remote']);

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function safeDecode(segment: string): string {
    try {
        return decodeURIComponent(segment);
    } catch {
        return segment;
    }
}

/** Percent-decode unreserved bytes and uppercase the remaining escapes. */
function normalizePercentEncoding(pathname: string): string {
    return pathname
        .replace(/%([0-9a-fA-F]{2})/g, (_match, hex: string) => {
            const ch = String.fromCharCode(Number.parseInt(hex, 16));
            return /[A-Za-z0-9\-._~]/.test(ch) ? ch : `%${hex.toUpperCase()}`;
        })
        .replace(/\/{2,}/g, '/');
}

function formatForFileName(fileName: string): RecentModelFormat | undefined {
    const lower = fileName.toLowerCase();
    const checks: ReadonlyArray<readonly [string, RecentModelFormat]> = [
        ['.nuke-cad', 'nuke-cad'],
        ['.step', 'step'],
        ['.stp', 'step'],
        ['.brep', 'brep'],
        ['.py', 'script']
    ];
    for (const [extension, format] of checks) {
        if (lower.endsWith(extension)) {
            // Require a non-empty stem so `.step` alone is not a model.
            return fileName.length > extension.length ? format : undefined;
        }
    }
    return undefined;
}

/**
 * Canonical identity for a recent-model URI, or undefined when the value
 * is not a supported model URI. Rejects unsupported schemes, credentials,
 * queries, fragments, raw whitespace, and unsupported extensions; never
 * lower-cases the path.
 */
export function canonicalRecentModelUri(value: unknown): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const trimmed = value.trim();
    if (trimmed.length === 0 || /[\s\u0000-\u001f\u007f]/.test(trimmed)) {
        return undefined;
    }
    let url: URL;
    try {
        url = new URL(trimmed);
    } catch {
        return undefined;
    }
    const scheme = url.protocol.replace(/:$/, '').toLowerCase();
    if (!SUPPORTED_SCHEMES.has(scheme)) {
        return undefined;
    }
    if (url.username.length > 0 || url.password.length > 0 || url.search.length > 0 || url.hash.length > 0) {
        return undefined;
    }
    let host = url.hostname.toLowerCase();
    if (scheme === 'file' && (host === '' || host === 'localhost')) {
        host = '';
    }
    let pathname = normalizePercentEncoding(url.pathname);
    pathname = pathname.replace(/^\/([a-z]):/, (_match, drive: string) => `/${drive.toUpperCase()}:`);
    if (pathname.length === 0 || pathname === '/') {
        return undefined;
    }
    const segments = pathname.split('/').filter((segment) => segment.length > 0);
    const fileName = safeDecode(segments[segments.length - 1] ?? '');
    if (formatForFileName(fileName) === undefined) {
        return undefined;
    }
    return `${scheme}://${host}${pathname}`;
}

/** True when the value names a supported recent-model URI. */
export function isSupportedRecentModelUri(value: unknown): boolean {
    return canonicalRecentModelUri(value) !== undefined;
}

/** Format of a (possibly uncanonicalized) model URI, when supported. */
export function recentModelFormat(uri: string): RecentModelFormat | undefined {
    const canonical = canonicalRecentModelUri(uri);
    if (canonical === undefined) {
        return undefined;
    }
    const fileName = safeDecode(canonical.split('/').pop() ?? '');
    return formatForFileName(fileName);
}

/** Welcome-screen format label for a recent model, when supported. */
export function recentModelFormatLabel(uri: string): string | undefined {
    switch (recentModelFormat(uri)) {
        case 'nuke-cad':
            return 'Nuke CAD';
        case 'step':
            return 'STEP';
        case 'brep':
            return 'BREP';
        case 'script':
            return 'Script';
        default:
            return undefined;
    }
}

/** Decoded file name of a model URI ('' when unparseable). */
export function recentModelFileName(uri: string): string {
    const canonical = canonicalRecentModelUri(uri);
    if (canonical === undefined) {
        return '';
    }
    return safeDecode(canonical.split('/').pop() ?? '');
}

/** Decoded parent path of a model URI ('' when unparseable or at the root). */
export function recentModelParentPath(uri: string): string {
    const canonical = canonicalRecentModelUri(uri);
    if (canonical === undefined) {
        return '';
    }
    const authorityEnd = canonical.indexOf('/', canonical.indexOf('://') + 3);
    if (authorityEnd < 0) {
        return '';
    }
    const pathname = canonical.slice(authorityEnd);
    const segments = pathname.split('/').filter((segment) => segment.length > 0);
    if (segments.length <= 1) {
        return '';
    }
    return `/${segments.slice(0, -1).map(safeDecode).join('/')}`;
}

/**
 * Normalize an entry list: canonical URIs only, first occurrence wins on
 * duplicates, newest-first order preserved, capped at
 * {@link MAX_RECENT_MODELS}.
 */
export function normalizeRecentModels(entries: readonly unknown[]): RecentModelEntry[] {
    const normalized: RecentModelEntry[] = [];
    const seen = new Set<string>();
    for (const entry of entries) {
        const rawUri = isRecord(entry) ? entry.uri : entry;
        const uri = canonicalRecentModelUri(rawUri);
        if (uri === undefined || seen.has(uri)) {
            continue;
        }
        seen.add(uri);
        normalized.push({ uri });
        if (normalized.length >= MAX_RECENT_MODELS) {
            break;
        }
    }
    return normalized;
}

/**
 * Promote a model URI to the front of the MRU (deduplicated by canonical
 * identity, capped at {@link MAX_RECENT_MODELS}). An unsupported URI
 * returns the normalized list unchanged.
 */
export function promoteRecentModel(entries: readonly RecentModelEntry[], uri: string): RecentModelEntry[] {
    const canonical = canonicalRecentModelUri(uri);
    const normalized = normalizeRecentModels(entries);
    if (canonical === undefined) {
        return normalized;
    }
    return [{ uri: canonical }, ...normalized.filter((entry) => entry.uri !== canonical)].slice(0, MAX_RECENT_MODELS);
}

/** Remove one model URI (by canonical identity) from the MRU. */
export function removeRecentModel(entries: readonly RecentModelEntry[], uri: string): RecentModelEntry[] {
    const canonical = canonicalRecentModelUri(uri);
    const normalized = normalizeRecentModels(entries);
    if (canonical === undefined) {
        return normalized;
    }
    return normalized.filter((entry) => entry.uri !== canonical);
}

/** Serialize the MRU to its versioned persisted snapshot. */
export function serializeRecentModels(entries: readonly RecentModelEntry[]): RecentModelsSnapshot {
    return { version: RECENT_MODELS_VERSION, entries: normalizeRecentModels(entries) };
}

/**
 * Parse a persisted snapshot (object or JSON text). Malformed values and
 * future versions yield an empty list; entries are re-canonicalized and
 * capped, and only URI records survive.
 */
export function parseRecentModels(value: unknown): RecentModelEntry[] {
    let parsed: unknown = value;
    if (typeof value === 'string') {
        try {
            parsed = JSON.parse(value);
        } catch {
            return [];
        }
    }
    if (!isRecord(parsed) || parsed.version !== RECENT_MODELS_VERSION || !Array.isArray(parsed.entries)) {
        return [];
    }
    return normalizeRecentModels(parsed.entries);
}
