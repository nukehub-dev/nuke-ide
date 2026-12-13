// *****************************************************************************
// Copyright (C) 2024 NukeHub and others.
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
 * Bounded OpenFOAM log evidence.
 *
 * Helpers in this module only read text. They never touch the filesystem,
 * never throw for missing or truncated input, and always return at most a
 * short excerpt so a finding row stays readable and copyable.
 *
 * @module openfoam-studio/browser/widgets
 */

/** Recognized OpenFOAM log failures. */
export type OpenFOAMLogEvidenceKind =
    'fatal' | 'undefined-keyword' | 'missing-file' | 'missing-boundary-field' | 'missing-boundary-definition' | 'checkmesh';

/** One bounded failure extracted from a solver or mesh log. */
export interface OpenFOAMLogEvidence {
    kind: OpenFOAMLogEvidenceKind;
    /** Stable finding code (`openfoam.log-*`). */
    code: string;
    /** Concrete message shown first by a review finding. */
    message: string;
    /** One-based line number of the decisive line. */
    line: number;
    /** At most five clipped lines around the failure. */
    excerpt: string[];
    /** Excerpt joined with newlines for display and copying. */
    detail: string;
}

/** Bound applied to one excerpt line. */
export const OPENFOAM_LOG_LINE_LIMIT = 240;

/** Bound applied to the number of excerpt lines. */
export const OPENFOAM_LOG_EXCERPT_LINES = 5;

export interface OpenFOAMLogExcerptOptions {
    /** Lines kept before the decisive line. */
    before?: number;
    /** Lines kept after the decisive line. */
    after?: number;
    /** Maximum excerpt lines. Defaults to {@link OPENFOAM_LOG_EXCERPT_LINES}. */
    maxLines?: number;
    /** Maximum characters per line. Defaults to {@link OPENFOAM_LOG_LINE_LIMIT}. */
    maxLineLength?: number;
}

const ANSI_ESCAPE = /\u001b\[[0-9;]*[A-Za-z]/g;
const RANK_PREFIX = /^\s*(?:\[\d+\]|\[[A-Za-z0-9_.-]+\])\s*/;
const FATAL_ERROR = /FOAM FATAL(?: IO)? ERROR/i;
const UNDEFINED_KEYWORD = /keyword\s+(.+?)\s+is undefined in dictionary/i;
const MISSING_FILE = /Cannot find file\b/i;
const MISSING_BOUNDARY_FIELD = /boundary field\s+(.+?)\s+not found/i;
const MISSING_BOUNDARY_DEFINITION = /boundary definition\s+(.+?)\s+not found/i;
const CHECKMESH_FAILURE = /^\s*Failed\s+\d+\s+mesh checks?\.\s*$/i;

/** Split log text into physical lines and normalize CRLF and bare CR. */
export function logLines(text: string | undefined | null): string[] {
    if (typeof text !== 'string' || text.length === 0) {
        return [];
    }
    return text.split(/\r\n|\n|\r/);
}

/** Strip ANSI escapes, rank prefixes, and a leading OpenFOAM marker. */
export function cleanLogLine(line: string): string {
    return line
        .replace(ANSI_ESCAPE, '')
        .replace(RANK_PREFIX, '')
        .replace(/^\s*-->\s*/, '')
        .replace(/\s+$/, '');
}

/** Strip terminal escapes and solver rank prefixes without dropping OpenFOAM markers. */
function excerptLine(line: string): string {
    return line.replace(ANSI_ESCAPE, '').replace(RANK_PREFIX, '').replace(/\r/g, '').replace(/\s+$/, '');
}

/** Clip one line for display without losing the start of the message. */
export function clipLogLine(line: string, maxLength: number = OPENFOAM_LOG_LINE_LIMIT): string {
    const clean = excerptLine(line);
    const limit = Number.isFinite(maxLength) && maxLength > 0 ? Math.floor(maxLength) : OPENFOAM_LOG_LINE_LIMIT;
    return clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean;
}

/**
 * Find the one-based line matching a pattern.
 *
 * A missing pattern match, empty text, or an invalid regex object returns
 * `undefined`. Global and sticky flags are ignored so repeated calls do not
 * depend on `lastIndex`.
 */
export function findLogLine(text: string | undefined | null, pattern: RegExp): number | undefined {
    const lines = logLines(text);
    const flags = pattern.flags.replace(/[gy]/g, '');
    let matcher: RegExp;
    try {
        matcher = new RegExp(pattern.source, flags);
    } catch {
        return undefined;
    }
    for (let index = 0; index < lines.length; index++) {
        matcher.lastIndex = 0;
        if (matcher.test(lines[index]) || matcher.test(cleanLogLine(lines[index]))) {
            return index + 1;
        }
    }
    return undefined;
}

/** One-based line of the first `FOAM FATAL ERROR` or `FOAM FATAL IO ERROR`. */
export function findFatalErrorLine(text: string | undefined | null): number | undefined {
    return findLogLine(text, FATAL_ERROR);
}

/**
 * Extract a bounded excerpt around a one-based line.
 *
 * The decisive line is always included when it exists. Input beyond the end
 * of the log is clamped instead of throwing, so a truncated final line is
 * still readable.
 */
export function extractLogExcerpt(text: string | undefined | null, line: number, options: OpenFOAMLogExcerptOptions = {}): string[] {
    const lines = logLines(text);
    if (lines.length === 0) {
        return [];
    }
    const maxLines =
        Number.isFinite(options.maxLines) && (options.maxLines as number) > 0
            ? Math.min(OPENFOAM_LOG_EXCERPT_LINES * 4, Math.floor(options.maxLines as number))
            : OPENFOAM_LOG_EXCERPT_LINES;
    const maxLineLength =
        Number.isFinite(options.maxLineLength) && (options.maxLineLength as number) > 0
            ? Math.floor(options.maxLineLength as number)
            : OPENFOAM_LOG_LINE_LIMIT;
    const before = Number.isFinite(options.before) && (options.before as number) > 0 ? Math.floor(options.before as number) : 0;
    const after = Number.isFinite(options.after) && (options.after as number) >= 0 ? Math.floor(options.after as number) : maxLines - 1;
    const index = Math.max(0, Math.min(lines.length - 1, Math.floor(line) - 1));
    const start = Math.max(0, index - before);
    const end = Math.min(lines.length, Math.max(index + 1 + after, start + 1));
    const boundedStart = Math.max(0, Math.min(start, Math.max(0, end - maxLines)));
    const boundedEnd = Math.min(lines.length, boundedStart + maxLines);
    return lines.slice(boundedStart, boundedEnd).map((entry) => clipLogLine(entry, maxLineLength));
}

/** Decide whether a line is a concrete checkMesh failure. */
export function isCheckMeshFailureLine(line: string): boolean {
    return CHECKMESH_FAILURE.test(cleanLogLine(line));
}

function firstMatchLine(text: string, pattern: RegExp): { line: number; match: RegExpMatchArray } | undefined {
    const lines = logLines(text);
    const flags = pattern.flags.replace(/[gy]/g, '');
    let matcher: RegExp;
    try {
        matcher = new RegExp(pattern.source, flags);
    } catch {
        return undefined;
    }
    for (let index = 0; index < lines.length; index++) {
        matcher.lastIndex = 0;
        const match = lines[index].match(matcher) ?? cleanLogLine(lines[index]).match(matcher);
        if (match) {
            return { line: index + 1, match };
        }
    }
    return undefined;
}

function evidenceFrom(
    kind: OpenFOAMLogEvidenceKind,
    code: string,
    message: string,
    text: string,
    line: number,
    options?: OpenFOAMLogExcerptOptions
): OpenFOAMLogEvidence {
    const excerpt = extractLogExcerpt(text, line, options);
    return { kind, code, message, line, excerpt, detail: excerpt.join('\n') };
}

/** Read the first concrete continuation after a bare `FOAM FATAL ERROR:` line. */
function fatalMessage(text: string, line: number): string {
    const lines = logLines(text);
    const index = line - 1;
    const marker = cleanLogLine(lines[index] ?? '');
    const inline = marker
        .replace(FATAL_ERROR, '')
        .replace(/^\s*:\s*/, '')
        .trim();
    if (inline.length > 0) {
        return `OpenFOAM fatal error: ${inline}`;
    }
    for (let next = index + 1; next < Math.min(lines.length, index + 3); next++) {
        const candidate = cleanLogLine(lines[next]);
        if (candidate.length === 0) {
            continue;
        }
        if (/^(?:file:|From function|in file|FOAM exiting)/i.test(candidate)) {
            break;
        }
        return `OpenFOAM fatal error: ${candidate}`;
    }
    return 'OpenFOAM reported a fatal error.';
}

/**
 * Recognize the most useful failure in a solver or checkMesh log.
 *
 * Specific dictionary and boundary failures win over a generic fatal marker
 * because they give the engineer a more precise correction target. The
 * function returns `undefined` for a clean log, a missing log, or text that
 * matches no supported failure.
 */
export function runLogEvidence(text: string | undefined | null, options: OpenFOAMLogExcerptOptions = {}): OpenFOAMLogEvidence | undefined {
    if (typeof text !== 'string' || text.length === 0) {
        return undefined;
    }
    const undefinedKeyword = firstMatchLine(text, UNDEFINED_KEYWORD);
    if (undefinedKeyword) {
        const keyword = undefinedKeyword.match[1]
            .replace(/^["']|["']$/g, '')
            .trim()
            .slice(0, 120);
        return evidenceFrom(
            'undefined-keyword',
            'openfoam.log-undefined-keyword',
            `Keyword ${keyword} is undefined in a dictionary.`,
            text,
            undefinedKeyword.line,
            options
        );
    }
    const missingBoundaryField = firstMatchLine(text, MISSING_BOUNDARY_FIELD);
    if (missingBoundaryField) {
        const field = missingBoundaryField.match[1]
            .replace(/^["']|["']$/g, '')
            .trim()
            .slice(0, 120);
        return evidenceFrom(
            'missing-boundary-field',
            'openfoam.log-missing-boundary-field',
            `Boundary field ${field} was not found.`,
            text,
            missingBoundaryField.line,
            options
        );
    }
    const missingBoundaryDefinition = firstMatchLine(text, MISSING_BOUNDARY_DEFINITION);
    if (missingBoundaryDefinition) {
        const boundary = missingBoundaryDefinition.match[1]
            .replace(/^["']|["']$/g, '')
            .trim()
            .slice(0, 120);
        return evidenceFrom(
            'missing-boundary-definition',
            'openfoam.log-missing-boundary-definition',
            `Boundary definition ${boundary} was not found.`,
            text,
            missingBoundaryDefinition.line,
            options
        );
    }
    const missingFile = firstMatchLine(text, MISSING_FILE);
    if (missingFile) {
        return evidenceFrom(
            'missing-file',
            'openfoam.log-missing-file',
            `Cannot find an OpenFOAM file: ${clipLogLine(logLines(text)[missingFile.line - 1])}`,
            text,
            missingFile.line,
            options
        );
    }
    const fatal = findFatalErrorLine(text);
    if (fatal !== undefined) {
        return evidenceFrom('fatal', 'openfoam.log-fatal-error', fatalMessage(text, fatal), text, fatal, {
            before: options.before ?? 1,
            ...options
        });
    }
    const checkMeshLine = logLines(text).findIndex((line) => isCheckMeshFailureLine(line));
    if (checkMeshLine >= 0) {
        return evidenceFrom(
            'checkmesh',
            'openfoam.log-checkmesh-failed',
            'checkMesh reported failed mesh checks.',
            text,
            checkMeshLine + 1,
            { before: 4, after: 0, ...options }
        );
    }
    return undefined;
}

/** Short, stable display label for one evidence kind. */
export const OPENFOAM_LOG_EVIDENCE_LABEL: Record<OpenFOAMLogEvidenceKind, string> = {
    fatal: 'Solver fatal error',
    'undefined-keyword': 'Undefined dictionary keyword',
    'missing-file': 'Missing case file',
    'missing-boundary-field': 'Missing boundary field',
    'missing-boundary-definition': 'Missing boundary definition',
    checkmesh: 'checkMesh failure'
};
