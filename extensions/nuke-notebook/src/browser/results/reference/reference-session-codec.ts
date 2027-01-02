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
// 3. Neither the name of the copyright holder nor the names of its contributors
//    may be used to endorse or promote products derived from this software
//    without specific prior written permission.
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
 * Pure portable comparison snapshot codec (`.nuke-comparison.json` v1).
 *
 * Encoding derives a fixed allowlist from an immutable AppliedGroup and
 * PlotView; private IDs, draft fingerprints, rows/masks/metrics, paths, file
 * handles and arbitrary CSV columns are never serialized. Decoding uses a
 * reviewed recursive-descent JSON parser (not JSON.parse), enforces byte,
 * depth, collection and text bounds, validates every scientific field again,
 * recomputes all rows/masks with the shared comparison engine, and returns a
 * detached fresh-ID snapshot only when every check succeeds.
 *
 * @module nuke-notebook/browser/results/reference
 */

import type {
    AppliedGroup,
    AppliedMember,
    CalculationEvidence,
    CalculationSeries,
    CalculationSource,
    Evidence,
    Grid,
    Issue,
    Meaning,
    Metric,
    Outcome,
    PlotView,
    ReferenceSeries,
    ReferenceSource,
    Role,
    Row,
    Scale,
    Source,
    SourceKind
} from './reference-types';
import {
    CALCULATION_EVIDENCE_OPTIONS,
    EVIDENCE_OPTIONS,
    METRIC_OPTIONS,
    REFERENCE_CSV_LIMITS,
    REFERENCE_TEXT_LIMITS
} from './reference-types';
import {
    isReferencePlaceholder,
    normalizeReferenceText,
    validateReferenceMeaning,
    validateReferenceSeries,
    validateReferenceSource
} from './reference-metadata';
import { analyseReference } from './reference-analysis';
import { validatePlotViewScales } from './reference-scale';
import type { PlotScaleSamples, ScaleSample } from './reference-scale';

export const NUKE_COMPARISON_FORMAT = 'nuke-comparison';
export const NUKE_COMPARISON_VERSION = 1;
export const NUKE_COMPARISON_MAX_BYTES = REFERENCE_CSV_LIMITS.maxBytes;
export const NUKE_COMPARISON_MAX_CALCULATIONS = 3;
export const NUKE_COMPARISON_DEFAULT_APPLICATION_VERSION = '0.6.0';
export const NUKE_COMPARISON_MAX_MAPPING_LINES = 16;
export const NUKE_COMPARISON_SOURCE_ID_LIMIT = 128;

const MAX_JSON_DEPTH = 12;
const MAX_JSON_ARRAY_ITEMS = 1024;
const MAX_JSON_OBJECT_KEYS = 64;
const MAX_JSON_STRING_LENGTH = 4096;
const MAX_JSON_NUMBER_TOKEN = 64;
const MAX_APPLICATION_VERSION_LENGTH = 64;

const ROOT_KEYS = ['format', 'version', 'application', 'reference', 'calculations', 'view'] as const;
const APPLICATION_KEYS = ['name', 'version'] as const;
const SERIES_KEYS = [
    'ordinal',
    'role',
    'sourceKind',
    'label',
    'evidence',
    'digest',
    'run',
    'citation',
    'note',
    'transformations',
    'mapping',
    'meaning',
    'grid',
    'values',
    'uncertainty'
] as const;
const MEANING_REQUIRED_KEYS = [
    'quantity',
    'unit',
    'coordinate',
    'coordinateUnit',
    'sampling',
    'normalization',
    'region',
    'state',
    'spectral'
] as const;
const MEANING_OPTIONAL_KEYS = ['particle', 'score', 'uncertaintyMeaning'] as const;
const VIEW_KEYS = ['metric', 'x', 'overlay', 'derived', 'active', 'visible', 'bars'] as const;
const BARS_KEYS = ['reference', 'calculations'] as const;

export interface ComparisonApplicationRecord {
    readonly name: 'NukeIDE';
    readonly version: string;
}

export type ComparisonScaleRecord =
    | Readonly<{ readonly kind: 'linear' }>
    | Readonly<{ readonly kind: 'log10' }>
    | Readonly<{ readonly kind: 'symlog'; readonly constant: string }>;

export type ComparisonGridRecord =
    | Readonly<{ readonly kind: 'points'; readonly x: readonly string[] }>
    | Readonly<{ readonly kind: 'bins'; readonly low: readonly string[]; readonly high: readonly string[] }>;

export interface ComparisonMeaningRecord {
    readonly quantity: string;
    readonly unit: string;
    readonly coordinate: string;
    readonly coordinateUnit: string;
    readonly sampling: string;
    readonly normalization: string;
    readonly region: string;
    readonly state: string;
    readonly spectral: string;
    readonly particle?: string;
    readonly score?: string;
    readonly uncertaintyMeaning?: 'absolute-standard';
}

export interface ComparisonSeriesRecord {
    readonly ordinal: number;
    readonly role: Role;
    readonly sourceKind: SourceKind;
    readonly label: string;
    readonly evidence: Evidence | CalculationEvidence;
    readonly digest: string | null;
    readonly run: string | null;
    readonly citation: string | null;
    readonly note: string | null;
    readonly transformations: string;
    readonly mapping: readonly string[];
    readonly meaning: ComparisonMeaningRecord;
    readonly grid: ComparisonGridRecord;
    readonly values: readonly string[];
    readonly uncertainty: readonly string[] | null;
}

export interface ComparisonViewRecord {
    readonly metric: Metric;
    readonly x: ComparisonScaleRecord;
    readonly overlay: ComparisonScaleRecord;
    readonly derived: ComparisonScaleRecord;
    readonly active: number;
    readonly visible: readonly number[];
    readonly bars: Readonly<{ readonly reference: boolean; readonly calculations: readonly number[] }>;
}

export interface ComparisonSessionRecord {
    readonly format: typeof NUKE_COMPARISON_FORMAT;
    readonly version: typeof NUKE_COMPARISON_VERSION;
    readonly application: ComparisonApplicationRecord;
    readonly reference: ComparisonSeriesRecord;
    readonly calculations: readonly ComparisonSeriesRecord[];
    readonly view: ComparisonViewRecord;
}

export interface EncodedComparisonSession {
    readonly text: string;
    readonly bytes: number;
    readonly filename: string;
}

export interface ComparisonSessionPreview {
    readonly referenceLabel: string;
    readonly calculationLabels: readonly string[];
    readonly rowCount: number;
    readonly evidence: readonly string[];
    readonly bytes: number;
    readonly applicationVersion: string;
}

export interface DecodedComparisonSession {
    readonly group: AppliedGroup;
    readonly view: PlotView;
    readonly preview: ComparisonSessionPreview;
}

export interface EncodeComparisonOptions {
    readonly applicationVersion?: string;
}

export interface DecodeComparisonOptions {
    readonly nextId?: () => string;
    readonly revision?: number;
}

// ---------------------------------------------------------------------------
// Canonical decimal tokens
// ---------------------------------------------------------------------------

/** Shortest lossless canonical decimal string for a finite binary64 value, or undefined for nonfinite. */
export function canonicalDecimal(value: number): string | undefined {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        return undefined;
    }
    const normalized = value === 0 ? 0 : value;
    const text = String(normalized);
    const parsed = Number(text);
    if (!Number.isFinite(parsed) || parsed !== normalized) {
        return undefined;
    }
    return text;
}

const CANONICAL_DECIMAL_PATTERN = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]\d+)?$/;

/** Strictly parse a canonical decimal token, rejecting non-canonical forms and overflow/underflow. */
export function parseCanonicalDecimal(token: unknown): number | undefined {
    if (typeof token !== 'string' || token.length === 0 || token.length > MAX_JSON_NUMBER_TOKEN) {
        return undefined;
    }
    if (!CANONICAL_DECIMAL_PATTERN.test(token)) {
        return undefined;
    }
    const value = Number(token);
    if (!Number.isFinite(value)) {
        return undefined;
    }
    return canonicalDecimal(value) === token ? value : undefined;
}

// ---------------------------------------------------------------------------
// Generic helpers
// ---------------------------------------------------------------------------

function deepFreeze<T>(value: T): T {
    if (value === null || typeof value !== 'object' || Object.isFrozen(value)) {
        return value;
    }
    Object.freeze(value);
    if (Array.isArray(value)) {
        for (const entry of value) {
            deepFreeze(entry);
        }
        return value;
    }
    for (const entry of Object.values(value as Record<string, unknown>)) {
        deepFreeze(entry);
    }
    return value;
}

class CodecIssueCollector {
    readonly issues: Issue[] = [];
    omitted = 0;

    push(code: string, message: string, extra: { readonly role?: Role; readonly row?: number; readonly column?: number } = {}): void {
        if (this.issues.length < REFERENCE_CSV_LIMITS.maxIssues) {
            this.issues.push(Object.freeze({ code, message, ...extra }));
        } else {
            this.omitted += 1;
        }
    }

    add(issues: readonly Issue[], omitted = 0): void {
        for (const issue of issues) {
            this.push(issue.code, issue.message, {
                ...(issue.role !== undefined ? { role: issue.role } : {}),
                ...(issue.row !== undefined ? { row: issue.row } : {}),
                ...(issue.column !== undefined ? { column: issue.column } : {})
            });
        }
        this.omitted += omitted;
    }

    get hasIssues(): boolean {
        return this.issues.length > 0;
    }

    fail<T>(): Outcome<T> {
        return { ok: false, issues: Object.freeze(this.issues.slice()), omitted: this.omitted };
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function codePointLength(value: string): number {
    return Array.from(value).length;
}

function hasForbiddenControlOrDirection(value: string): boolean {
    for (const character of value) {
        const code = character.codePointAt(0);
        if (code === undefined) {
            continue;
        }
        if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
            return true;
        }
        if (code === 0x061c || code === 0x200e || code === 0x200f) {
            return true;
        }
        if ((code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069)) {
            return true;
        }
    }
    return false;
}

function containsAbsolutePathLike(value: string): boolean {
    if (
        /^file:/i.test(value) ||
        value.startsWith('~') ||
        value.startsWith('\\\\') ||
        value.startsWith('//') ||
        /^[A-Za-z]:[\\/]/.test(value)
    ) {
        return true;
    }
    if (/(?:^|[\s("'=,;])\/(?:[^\s/]+\/)+/.test(value)) {
        return true;
    }
    if (/(?:^|[\s("'=,;])(?:\.\.\/)+/.test(value)) {
        return true;
    }
    return false;
}

function validateCodecText(
    raw: unknown,
    fieldLabel: string,
    maxLength: number,
    role: Role | undefined,
    issues: CodecIssueCollector,
    options: { readonly allowEmpty?: boolean; readonly allowPlaceholder?: boolean; readonly rejectPathLike?: boolean } = {}
): string | undefined {
    if (typeof raw !== 'string') {
        issues.push('schema-invalid', `${fieldLabel} must be text.`, role !== undefined ? { role } : {});
        return undefined;
    }
    const normalized = normalizeReferenceText(raw);
    if (normalized.length === 0) {
        if (options.allowEmpty === true) {
            return '';
        }
        issues.push('text-empty', `${fieldLabel} must not be blank.`, role !== undefined ? { role } : {});
        return undefined;
    }
    if (codePointLength(normalized) > maxLength) {
        issues.push('text-too-long', `${fieldLabel} must be at most ${maxLength} characters.`, role !== undefined ? { role } : {});
        return undefined;
    }
    if (hasForbiddenControlOrDirection(normalized)) {
        issues.push(
            'text-invalid',
            `Remove control characters or direction overrides from ${fieldLabel}.`,
            role !== undefined ? { role } : {}
        );
        return undefined;
    }
    if (
        (options.rejectPathLike !== false && containsAbsolutePathLike(normalized)) ||
        (typeof raw === 'string' && containsAbsolutePathLike(raw))
    ) {
        issues.push(
            'text-path-like',
            `${fieldLabel} must not contain local paths, drive prefixes or file URIs; local paths are never portable.`,
            role !== undefined ? { role } : {}
        );
        return undefined;
    }
    if (options.allowPlaceholder !== true && isReferencePlaceholder(normalized)) {
        issues.push(
            'text-placeholder',
            `${fieldLabel} must not be a placeholder such as "unknown", "unset", "n/a", "?" or "tbd".`,
            role !== undefined ? { role } : {}
        );
        return undefined;
    }
    return normalized;
}

function checkExactKeys(
    value: unknown,
    required: readonly string[],
    optional: readonly string[],
    label: string,
    issues: CodecIssueCollector,
    role?: Role
): value is Record<string, unknown> {
    if (!isRecord(value)) {
        issues.push('schema-invalid', `${label} must be an object.`, role !== undefined ? { role } : {});
        return false;
    }
    const keys = Object.keys(value);
    const allowed = new Set([...required, ...optional]);
    for (const key of keys) {
        if (!allowed.has(key)) {
            issues.push(
                'schema-unknown-key',
                `${label} contains unexpected key "${key.length > 40 ? `${key.slice(0, 37)}...` : key}".`,
                role !== undefined ? { role } : {}
            );
        }
    }
    for (const key of required) {
        if (!Object.prototype.hasOwnProperty.call(value, key)) {
            issues.push('schema-missing-key', `${label} is missing required key "${key}".`, role !== undefined ? { role } : {});
        }
    }
    return true;
}

function expectString(value: unknown, fieldLabel: string, issues: CodecIssueCollector, role?: Role): string | undefined {
    if (typeof value !== 'string') {
        issues.push('schema-invalid', `${fieldLabel} must be text.`, role !== undefined ? { role } : {});
        return undefined;
    }
    return value;
}

function expectNullableString(value: unknown, fieldLabel: string, issues: CodecIssueCollector, role?: Role): string | null | undefined {
    if (value === null) {
        return null;
    }
    if (typeof value !== 'string') {
        issues.push('schema-invalid', `${fieldLabel} must be text or null.`, role !== undefined ? { role } : {});
        return undefined;
    }
    return value;
}

function expectIntegerNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && !Object.is(value, -0);
}

function utf8ByteLength(text: string): number {
    let bytes = 0;
    for (let index = 0; index < text.length; index += 1) {
        const code = text.charCodeAt(index);
        if (code < 0x80) {
            bytes += 1;
        } else if (code < 0x800) {
            bytes += 2;
        } else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
            const next = text.charCodeAt(index + 1);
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

// ---------------------------------------------------------------------------
// Reviewed strict recursive-descent JSON parser
// ---------------------------------------------------------------------------

interface StrictJsonSuccess {
    readonly ok: true;
    readonly value: unknown;
}

interface StrictJsonFailure {
    readonly ok: false;
    readonly code: string;
    readonly message: string;
}

class StrictJsonError extends Error {
    readonly code: string;

    constructor(code: string, message: string) {
        super(message);
        this.code = code;
    }
}

class StrictJsonParser {
    private index = 0;

    constructor(private readonly text: string) {}

    parse(): unknown {
        this.skipWhitespace();
        const value = this.parseValue(1);
        this.skipWhitespace();
        if (this.index !== this.text.length) {
            this.fail('json-syntax', 'Unexpected trailing content after the JSON value.');
        }
        return value;
    }

    private fail(code: string, message: string): never {
        throw new StrictJsonError(code, message);
    }

    private skipWhitespace(): void {
        while (this.index < this.text.length) {
            const code = this.text.charCodeAt(this.index);
            if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) {
                this.index += 1;
            } else {
                break;
            }
        }
    }

    private parseValue(depth: number): unknown {
        if (depth > MAX_JSON_DEPTH) {
            this.fail('json-depth-exceeded', `JSON nesting must not exceed ${MAX_JSON_DEPTH} levels.`);
        }
        this.skipWhitespace();
        if (this.index >= this.text.length) {
            this.fail('json-syntax', 'Unexpected end of JSON input.');
        }
        const character = this.text[this.index];
        if (character === '{') {
            return this.parseObject(depth);
        }
        if (character === '[') {
            return this.parseArray(depth);
        }
        if (character === '"') {
            return this.parseString();
        }
        if (character === 't') {
            this.expectLiteral('true');
            return true;
        }
        if (character === 'f') {
            this.expectLiteral('false');
            return false;
        }
        if (character === 'n') {
            this.expectLiteral('null');
            return null;
        }
        if (character === '-' || (character >= '0' && character <= '9')) {
            return this.parseNumber();
        }
        this.fail('json-syntax', 'Unexpected character in JSON input.');
    }

    private expectLiteral(literal: string): void {
        if (this.text.slice(this.index, this.index + literal.length) !== literal) {
            this.fail('json-syntax', 'Malformed JSON literal.');
        }
        this.index += literal.length;
    }

    private parseObject(depth: number): Record<string, unknown> {
        this.index += 1;
        const object: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
        const keys = new Set<string>();
        this.skipWhitespace();
        if (this.text[this.index] === '}') {
            this.index += 1;
            return object;
        }
        let count = 0;
        while (this.index < this.text.length) {
            this.skipWhitespace();
            if (this.text[this.index] !== '"') {
                this.fail('json-syntax', 'JSON object keys must be double-quoted strings.');
            }
            const key = this.parseString();
            if (keys.has(key)) {
                this.fail('json-duplicate-key', `Duplicate JSON object key "${key.slice(0, 40)}".`);
            }
            keys.add(key);
            count += 1;
            if (count > MAX_JSON_OBJECT_KEYS) {
                this.fail('json-object-limit', `JSON objects may contain at most ${MAX_JSON_OBJECT_KEYS} keys.`);
            }
            this.skipWhitespace();
            if (this.text[this.index] !== ':') {
                this.fail('json-syntax', 'Expected ":" after a JSON object key.');
            }
            this.index += 1;
            const value = this.parseValue(depth + 1);
            Object.defineProperty(object, key, { value, enumerable: true, writable: true, configurable: true });
            this.skipWhitespace();
            const delimiter = this.text[this.index];
            if (delimiter === ',') {
                this.index += 1;
                continue;
            }
            if (delimiter === '}') {
                this.index += 1;
                return object;
            }
            this.fail('json-syntax', 'Expected "," or "}" in a JSON object.');
        }
        this.fail('json-syntax', 'Unterminated JSON object.');
    }

    private parseArray(depth: number): unknown[] {
        this.index += 1;
        const array: unknown[] = [];
        this.skipWhitespace();
        if (this.text[this.index] === ']') {
            this.index += 1;
            return array;
        }
        while (this.index < this.text.length) {
            const value = this.parseValue(depth + 1);
            array.push(value);
            if (array.length > MAX_JSON_ARRAY_ITEMS) {
                this.fail('json-array-limit', `JSON arrays may contain at most ${MAX_JSON_ARRAY_ITEMS} items.`);
            }
            this.skipWhitespace();
            const delimiter = this.text[this.index];
            if (delimiter === ',') {
                this.index += 1;
                continue;
            }
            if (delimiter === ']') {
                this.index += 1;
                return array;
            }
            this.fail('json-syntax', 'Expected "," or "]" in a JSON array.');
        }
        this.fail('json-syntax', 'Unterminated JSON array.');
    }

    private parseString(): string {
        this.index += 1;
        let result = '';
        while (this.index < this.text.length) {
            const character = this.text[this.index];
            const code = this.text.charCodeAt(this.index);
            if (character === '"') {
                this.index += 1;
                if (result.length > MAX_JSON_STRING_LENGTH) {
                    this.fail('json-string-limit', `JSON strings must be at most ${MAX_JSON_STRING_LENGTH} characters.`);
                }
                return result;
            }
            if (code < 0x20) {
                this.fail('json-syntax', 'Unescaped control character in JSON string.');
            }
            if (character === '\\') {
                this.index += 1;
                if (this.index >= this.text.length) {
                    this.fail('json-syntax', 'Unterminated JSON string escape.');
                }
                const escape = this.text[this.index];
                this.index += 1;
                switch (escape) {
                    case '"':
                        result += '"';
                        break;
                    case '\\':
                        result += '\\';
                        break;
                    case '/':
                        result += '/';
                        break;
                    case 'b':
                        result += '\b';
                        break;
                    case 'f':
                        result += '\f';
                        break;
                    case 'n':
                        result += '\n';
                        break;
                    case 'r':
                        result += '\r';
                        break;
                    case 't':
                        result += '\t';
                        break;
                    case 'u': {
                        const hex = this.text.slice(this.index, this.index + 4);
                        if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
                            this.fail('json-syntax', 'Malformed Unicode escape in JSON string.');
                        }
                        result += String.fromCharCode(parseInt(hex, 16));
                        this.index += 4;
                        break;
                    }
                    default:
                        this.fail('json-syntax', 'Unsupported escape sequence in JSON string.');
                }
                if (result.length > MAX_JSON_STRING_LENGTH) {
                    this.fail('json-string-limit', `JSON strings must be at most ${MAX_JSON_STRING_LENGTH} characters.`);
                }
                continue;
            }
            result += character;
            this.index += 1;
            if (result.length > MAX_JSON_STRING_LENGTH) {
                this.fail('json-string-limit', `JSON strings must be at most ${MAX_JSON_STRING_LENGTH} characters.`);
            }
        }
        this.fail('json-syntax', 'Unterminated JSON string.');
    }

    private parseNumber(): number {
        const rest = this.text.slice(this.index);
        const match = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(rest);
        if (!match) {
            this.fail('json-syntax', 'Malformed JSON number.');
        }
        const token = match[0];
        if (token.length > MAX_JSON_NUMBER_TOKEN) {
            this.fail('json-number-limit', `JSON number token exceeds ${MAX_JSON_NUMBER_TOKEN} characters.`);
        }
        const next = this.text[this.index + token.length];
        if (
            next !== undefined &&
            next !== ',' &&
            next !== '}' &&
            next !== ']' &&
            next !== ' ' &&
            next !== '\t' &&
            next !== '\n' &&
            next !== '\r'
        ) {
            this.fail('json-syntax', 'Malformed JSON number.');
        }
        const value = Number(token);
        if (!Number.isFinite(value)) {
            this.fail('json-number-nonfinite', 'JSON numbers must be finite; overflow is rejected.');
        }
        this.index += token.length;
        return value;
    }
}

function parseStrictJson(text: string): StrictJsonSuccess | StrictJsonFailure {
    try {
        const value = new StrictJsonParser(text).parse();
        return { ok: true, value };
    } catch (error) {
        if (error instanceof StrictJsonError) {
            return { ok: false, code: error.code, message: error.message };
        }
        return { ok: false, code: 'json-syntax', message: 'Malformed JSON input.' };
    }
}

// ---------------------------------------------------------------------------
// Encoding helpers
// ---------------------------------------------------------------------------

function stableHashHex(input: string): string {
    let hash = 0x811c9dc5;
    for (let index = 0; index < input.length; index += 1) {
        hash ^= input.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16).padStart(8, '0');
}

function sanitizeFilenamePart(text: string, fallback: string): string {
    let normalized = typeof text === 'string' ? text : '';
    try {
        normalized = normalized.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
    } catch {
        // Keep original text when normalization is unavailable.
    }
    const slug = normalized
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 32)
        .replace(/-+$/g, '');
    return slug.length > 0 ? slug : fallback;
}

function validateApplicationVersion(raw: unknown, issues: CodecIssueCollector): string | undefined {
    if (typeof raw !== 'string') {
        issues.push('application-invalid', 'Application version must be text.');
        return undefined;
    }
    const normalized = raw.trim();
    if (
        normalized.length === 0 ||
        normalized.length > MAX_APPLICATION_VERSION_LENGTH ||
        !/^[0-9A-Za-z][0-9A-Za-z._+-]*$/.test(normalized)
    ) {
        issues.push(
            'application-invalid',
            `Application version must be 1-${MAX_APPLICATION_VERSION_LENGTH} characters of letters, digits, ".", "_", "+" or "-".`
        );
        return undefined;
    }
    return normalized;
}

interface ParsedMappingLine {
    readonly normalized: string;
    readonly bodyKey: string;
}

function collapseMappingWhitespace(value: string): string {
    return normalizeReferenceText(value).replace(/\s+/g, ' ');
}

const ALLOWED_MAPPING_TARGET_SEQUENCES = new Set([
    'x,y',
    'x,y,absolute standard uncertainty',
    'low,high,y',
    'low,high,y,absolute standard uncertainty'
]);

/**
 * Validate one controller mapping summary line and derive its canonical key.
 * The accepted shape mirrors reference-session.ts:
 *   Reference: <column> → x, <column> → y[, <column> → absolute standard uncertainty]
 *   Reference: no mapping
 *   Calculation: <same CSV/table forms>
 *   Calculation: notebook output or pin
 *   Calculation: single numeric series → x, y[, absolute standard uncertainty]
 */
function parseMappingLine(line: string, expectedRole: Role): ParsedMappingLine | undefined {
    const prefixMatch = /^(Reference|Calculation):(.*)$/.exec(line);
    if (!prefixMatch) {
        return undefined;
    }
    const prefix = prefixMatch[1];
    const expectedPrefix = expectedRole === 'reference' ? 'Reference' : 'Calculation';
    if (prefix !== expectedPrefix) {
        return undefined;
    }
    const body = collapseMappingWhitespace(prefixMatch[2]);
    if (body.length === 0) {
        return undefined;
    }
    const lowerBody = body.toLowerCase();
    if (lowerBody === 'no mapping') {
        return { normalized: `${expectedPrefix}: no mapping`, bodyKey: 'no mapping' };
    }
    if (expectedRole === 'calculation' && lowerBody === 'notebook output or pin') {
        return { normalized: 'Calculation: notebook output or pin', bodyKey: 'notebook output or pin' };
    }
    if (expectedRole === 'calculation') {
        const specialMatch = /^single numeric series\s*→\s*x,\s*y(?:,\s*absolute standard uncertainty)?$/i.exec(body);
        if (specialMatch) {
            const hasUncertainty = /absolute standard uncertainty/i.test(body);
            const canonical = `single numeric series → x, y${hasUncertainty ? ', absolute standard uncertainty' : ''}`;
            return { normalized: `Calculation: ${canonical}`, bodyKey: canonical.toLowerCase() };
        }
    }
    const rawSegments = body.split(',').map((segment) => collapseMappingWhitespace(segment));
    if (rawSegments.length < 2 || rawSegments.length > 4 || rawSegments.some((segment) => segment.length === 0)) {
        return undefined;
    }
    const segments: Array<{ readonly source: string; readonly target: string }> = [];
    for (const segment of rawSegments) {
        const arrowIndex = segment.indexOf('→');
        if (arrowIndex <= 0 || segment.indexOf('→', arrowIndex + 1) !== -1) {
            return undefined;
        }
        const source = collapseMappingWhitespace(segment.slice(0, arrowIndex));
        const target = collapseMappingWhitespace(segment.slice(arrowIndex + 1)).toLowerCase();
        if (
            source.length === 0 ||
            target.length === 0 ||
            source.includes(',') ||
            isReferencePlaceholder(source) ||
            containsAbsolutePathLike(source) ||
            hasForbiddenControlOrDirection(source)
        ) {
            return undefined;
        }
        segments.push({ source, target });
    }
    const targetSequence = segments.map((segment) => segment.target).join(',');
    if (!ALLOWED_MAPPING_TARGET_SEQUENCES.has(targetSequence)) {
        return undefined;
    }
    const normalized = `${expectedPrefix}: ${segments.map((segment) => `${segment.source} → ${segment.target}`).join(', ')}`;
    const bodyKey = segments.map((segment) => `${segment.source}→${segment.target}`).join(',');
    return { normalized, bodyKey };
}

function normalizeMappingLines(
    raw: unknown,
    role: Role,
    issues: CodecIssueCollector,
    fieldLabel = 'Mapping'
): readonly string[] | undefined {
    if (!Array.isArray(raw)) {
        issues.push('schema-invalid', `${fieldLabel} must be an array of summary lines.`, { role });
        return undefined;
    }
    if (raw.length === 0) {
        issues.push('mapping-empty', `${fieldLabel} must contain at least one reviewed mapping summary line.`, { role });
        return undefined;
    }
    if (raw.length > NUKE_COMPARISON_MAX_MAPPING_LINES) {
        issues.push('mapping-too-long', `${fieldLabel} may contain at most ${NUKE_COMPARISON_MAX_MAPPING_LINES} summary lines.`, {
            role
        });
        return undefined;
    }
    const lines: string[] = [];
    const seenKeys = new Set<string>();
    for (let index = 0; index < raw.length; index += 1) {
        const normalized = validateCodecText(
            raw[index],
            `${fieldLabel} line ${index + 1}`,
            REFERENCE_TEXT_LIMITS.maxMappingSummary,
            role,
            issues
        );
        if (normalized === undefined) {
            return undefined;
        }
        const parsed = parseMappingLine(normalized, role);
        if (parsed === undefined) {
            issues.push(
                'mapping-invalid',
                `${fieldLabel} line ${index + 1} must be a reviewed "${role === 'reference' ? 'Reference' : 'Calculation'}: ..." mapping summary.`,
                { role }
            );
            return undefined;
        }
        if (seenKeys.has(parsed.bodyKey)) {
            issues.push('mapping-duplicate', `${fieldLabel} repeats an equivalent mapping summary line.`, { role });
            return undefined;
        }
        seenKeys.add(parsed.bodyKey);
        lines.push(parsed.normalized);
    }
    return lines;
}

type GroupDuplicateInput = Pick<ComparisonSeriesRecord, 'ordinal' | 'role' | 'sourceKind' | 'label' | 'run' | 'digest' | 'mapping'>;

function mappingDuplicateKey(lines: readonly string[], role: Role): string {
    return lines.map((line) => parseMappingLine(line, role)?.bodyKey ?? collapseMappingWhitespace(line)).join(' | ');
}

function groupDuplicateIdentity(item: GroupDuplicateInput): string {
    const mappingKey = mappingDuplicateKey(item.mapping, item.role);
    if (item.sourceKind === 'csv') {
        return ['csv', item.digest ?? '', mappingKey].join('|');
    }
    return [item.sourceKind, collapseMappingWhitespace(item.label), collapseMappingWhitespace(item.run ?? ''), mappingKey].join('|');
}

/** Reject duplicate source+mapping pairs across reference and calculations. */
function validateGroupSourceDuplicates(series: readonly GroupDuplicateInput[], issues: CodecIssueCollector): void {
    const seen = new Map<string, GroupDuplicateInput>();
    for (const item of series) {
        const key = groupDuplicateIdentity(item);
        const prior = seen.get(key);
        if (prior !== undefined) {
            if (prior.role === 'reference') {
                issues.push(
                    'identical-source',
                    `Reference and calculation ${item.ordinal} use the same source and mapping. Choose different columns, a different file or a different attributed run.`,
                    { role: 'calculation' }
                );
            } else {
                issues.push(
                    'identical-source',
                    `Calculations ${prior.ordinal} and ${item.ordinal} use the same source and mapping. Choose different columns, a different file or a different attributed run.`,
                    { role: 'calculation' }
                );
            }
            continue;
        }
        seen.set(key, item);
    }
}

function encodeScaleRecord(scale: Scale, axisLabel: string, issues: CodecIssueCollector): ComparisonScaleRecord | undefined {
    if (!scale || typeof scale !== 'object') {
        issues.push('view-scale-invalid', `${axisLabel} scale must be an object.`);
        return undefined;
    }
    const record = scale as unknown as Record<string, unknown>;
    if (scale.kind === 'linear' || scale.kind === 'log10') {
        return Object.freeze({ kind: scale.kind });
    }
    if (scale.kind === 'symlog') {
        if (typeof scale.constant !== 'number' || !Number.isFinite(scale.constant) || scale.constant <= 0) {
            issues.push('view-scale-invalid', `${axisLabel} symlog constant must be a positive finite number in axis units.`);
            return undefined;
        }
        const token = canonicalDecimal(scale.constant);
        if (token === undefined) {
            issues.push('view-scale-invalid', `${axisLabel} symlog constant cannot be encoded losslessly.`);
            return undefined;
        }
        return Object.freeze({ kind: 'symlog', constant: token });
    }
    void record;
    issues.push('view-scale-invalid', `${axisLabel} scale must be linear, log10 or symlog.`);
    return undefined;
}

function rowsEqual(left: readonly Row[], right: readonly Row[]): boolean {
    if (left.length !== right.length) {
        return false;
    }
    for (let index = 0; index < left.length; index += 1) {
        const a = left[index];
        const b = right[index];
        if (a.index !== b.index) {
            return false;
        }
        for (const metric of METRIC_OPTIONS) {
            const entryA = a[metric];
            const entryB = b[metric];
            if (entryA.value !== entryB.value || (entryA.reason ?? null) !== (entryB.reason ?? null)) {
                return false;
            }
        }
    }
    return true;
}

function buildEncodedGrid(grid: Grid, role: Role, issues: CodecIssueCollector): ComparisonGridRecord | undefined {
    if (grid.kind === 'points') {
        const x: string[] = [];
        for (const value of grid.x) {
            const token = canonicalDecimal(value);
            if (token === undefined) {
                issues.push('number-nonfinite', 'Point coordinates must be finite binary64 values.', { role });
                return undefined;
            }
            x.push(token);
        }
        return { kind: 'points', x };
    }
    const low: string[] = [];
    const high: string[] = [];
    for (const value of grid.low) {
        const token = canonicalDecimal(value);
        if (token === undefined) {
            issues.push('number-nonfinite', 'Bin lower bounds must be finite binary64 values.', { role });
            return undefined;
        }
        low.push(token);
    }
    for (const value of grid.high) {
        const token = canonicalDecimal(value);
        if (token === undefined) {
            issues.push('number-nonfinite', 'Bin upper bounds must be finite binary64 values.', { role });
            return undefined;
        }
        high.push(token);
    }
    return { kind: 'bins', low, high };
}

function buildEncodedMeaning(
    meaning: Meaning,
    uncertaintyPresent: boolean,
    role: Role,
    issues: CodecIssueCollector
): ComparisonMeaningRecord | undefined {
    if (uncertaintyPresent) {
        if (meaning.uncertaintyMeaning !== 'absolute-standard') {
            issues.push(
                'uncertainty-meaning-required',
                'Supplied absolute standard uncertainty requires uncertaintyMeaning "absolute-standard".',
                { role }
            );
            return undefined;
        }
    }
    const record: Record<string, string> = {
        quantity: meaning.quantity,
        unit: meaning.unit,
        coordinate: meaning.coordinate,
        coordinateUnit: meaning.coordinateUnit,
        sampling: meaning.sampling,
        normalization: meaning.normalization,
        region: meaning.region,
        state: meaning.state,
        spectral: meaning.spectral
    };
    if (meaning.particle !== undefined) {
        record.particle = meaning.particle;
    }
    if (meaning.score !== undefined) {
        record.score = meaning.score;
    }
    if (uncertaintyPresent) {
        record.uncertaintyMeaning = 'absolute-standard';
    }
    return record as unknown as ComparisonMeaningRecord;
}

function encodeSeriesRecord(
    role: Role,
    ordinal: number,
    canonicalSeries: ReferenceSeries | CalculationSeries,
    rawMapping: unknown,
    rawTransformations: unknown,
    issues: CodecIssueCollector
): ComparisonSeriesRecord | undefined {
    const mapping = normalizeMappingLines(rawMapping, role, issues);
    if (mapping === undefined) {
        return undefined;
    }
    const transformations = validateCodecText(rawTransformations, 'Transformation notes', REFERENCE_TEXT_LIMITS.maxNote, role, issues, {
        allowEmpty: true,
        rejectPathLike: true
    });
    if (transformations === undefined) {
        return undefined;
    }
    const source = canonicalSeries.source;
    const label = validateCodecText(source.label, 'Source label', REFERENCE_TEXT_LIMITS.maxLabel, role, issues, {
        rejectPathLike: true
    });
    if (label === undefined) {
        return undefined;
    }
    const evidence = source.evidence;
    const allowedEvidence = role === 'reference' ? EVIDENCE_OPTIONS : CALCULATION_EVIDENCE_OPTIONS;
    if (typeof evidence !== 'string' || !(allowedEvidence as readonly string[]).includes(evidence)) {
        issues.push('source-evidence-invalid', 'Source evidence is not valid for this role.', { role });
        return undefined;
    }
    let digest: string | null = null;
    let run: string | null = null;
    if (source.kind === 'csv') {
        if (!/^[0-9a-f]{64}$/.test(source.digest)) {
            issues.push('source-digest-invalid', 'CSV sources require a full lowercase 64-character SHA-256 digest.', { role });
            return undefined;
        }
        digest = source.digest;
    } else if (source.kind === 'pin' || source.kind === 'output') {
        if (role === 'reference') {
            issues.push('source-kind-invalid', 'Reference sources must be local CSV files.', { role });
            return undefined;
        }
        const rawRun = source.run;
        const safeRun = validateCodecText(rawRun, 'Run context', REFERENCE_TEXT_LIMITS.maxLabel, role, issues, {
            allowPlaceholder: false,
            rejectPathLike: true
        });
        if (safeRun === undefined) {
            return undefined;
        }
        run = safeRun;
    } else {
        issues.push('source-kind-invalid', 'Unsupported source kind.', { role });
        return undefined;
    }
    let citation: string | null = null;
    if (source.citation !== undefined && source.citation.length > 0) {
        const safeCitation = validateCodecText(source.citation, 'Citation', REFERENCE_TEXT_LIMITS.maxCitation, role, issues, {
            allowEmpty: true,
            allowPlaceholder: false
        });
        if (safeCitation === undefined) {
            return undefined;
        }
        citation = safeCitation.length > 0 ? safeCitation : null;
    }
    let note: string | null = null;
    if (source.note !== undefined && source.note.length > 0) {
        const safeNote = validateCodecText(source.note, 'Source note', REFERENCE_TEXT_LIMITS.maxNote, role, issues, {
            allowEmpty: true,
            allowPlaceholder: false
        });
        if (safeNote === undefined) {
            return undefined;
        }
        note = safeNote.length > 0 ? safeNote : null;
    }
    const grid = buildEncodedGrid(canonicalSeries.grid, role, issues);
    if (grid === undefined) {
        return undefined;
    }
    const values: string[] = [];
    for (const value of canonicalSeries.values) {
        const token = canonicalDecimal(value);
        if (token === undefined) {
            issues.push('number-nonfinite', 'Series values must be finite binary64 values.', { role });
            return undefined;
        }
        values.push(token);
    }
    const uncertaintyRaw = canonicalSeries.absoluteStandardUncertainty;
    let uncertainty: string[] | null = null;
    if (uncertaintyRaw !== undefined) {
        if (!Array.isArray(uncertaintyRaw) || uncertaintyRaw.length !== canonicalSeries.values.length) {
            issues.push('uncertainty-incomplete', 'Supplied uncertainty must contain one complete value per row or be omitted.', {
                role
            });
            return undefined;
        }
        uncertainty = [];
        for (const value of uncertaintyRaw) {
            const token = canonicalDecimal(value);
            if (token === undefined || value < 0) {
                issues.push('uncertainty-invalid', 'Supplied uncertainty must be finite nonnegative binary64 values.', { role });
                return undefined;
            }
            uncertainty.push(token);
        }
    }
    const meaning = buildEncodedMeaning(canonicalSeries.meaning, uncertainty !== null, role, issues);
    if (meaning === undefined) {
        return undefined;
    }
    return {
        ordinal,
        role,
        sourceKind: source.kind,
        label,
        evidence,
        digest,
        run,
        citation,
        note,
        transformations,
        mapping,
        meaning,
        grid,
        values,
        uncertainty
    };
}

function resolveViewOrdinal(
    id: string,
    group: AppliedGroup,
    issues: CodecIssueCollector,
    kind: 'active' | 'visible' | 'bars'
): number | undefined {
    for (let index = 0; index < group.members.length; index += 1) {
        if (group.members[index].slotId === id) {
            return index + 1;
        }
    }
    if (group.members.length === 1 && id === 'calculation') {
        return 1;
    }
    issues.push(
        `view-${kind}-invalid`,
        `View references an unknown calculation id "${id.length > 40 ? `${id.slice(0, 37)}...` : id}"; only ordinal-mapped calculations are portable.`
    );
    return undefined;
}

// ---------------------------------------------------------------------------
// Public encode API
// ---------------------------------------------------------------------------

/**
 * Derive the fixed v1 allowlist from an immutable AppliedGroup and PlotView.
 * Ordinals: reference = 0, calculations = 1..n in group member order.
 */
export function encodeComparisonSession(
    group: AppliedGroup,
    view: PlotView,
    options: EncodeComparisonOptions = {}
): Outcome<EncodedComparisonSession> {
    const issues = new CodecIssueCollector();
    if (!isRecord(group)) {
        issues.push('group-invalid', 'An applied comparison group is required.');
        return issues.fail();
    }
    if (!Array.isArray(group.members) || group.members.length < 1 || group.members.length > NUKE_COMPARISON_MAX_CALCULATIONS) {
        issues.push(
            'group-members-invalid',
            `A comparison snapshot requires one reference and 1-${NUKE_COMPARISON_MAX_CALCULATIONS} calculations.`
        );
        return issues.fail();
    }
    if (!isRecord(view)) {
        issues.push('view-invalid', 'A plot view is required.');
        return issues.fail();
    }
    const applicationVersion = validateApplicationVersion(
        options && options.applicationVersion !== undefined ? options.applicationVersion : NUKE_COMPARISON_DEFAULT_APPLICATION_VERSION,
        issues
    );
    if (applicationVersion === undefined) {
        return issues.fail();
    }

    const referenceOutcome = validateReferenceSeries(group.reference);
    if (!referenceOutcome.ok) {
        issues.add(referenceOutcome.issues, referenceOutcome.omitted);
        return issues.fail();
    }
    if (referenceOutcome.value.role !== 'reference' || group.reference.role !== 'reference') {
        issues.push('series-role-invalid', 'The reference series must use role "reference".', { role: 'reference' });
        return issues.fail();
    }
    const canonicalReference = referenceOutcome.value;
    const canonicalMembers: Array<{
        readonly member: AppliedMember;
        readonly calculation: CalculationSeries;
        readonly rows: readonly Row[];
    }> = [];
    for (let index = 0; index < group.members.length; index += 1) {
        const rawMember: unknown = group.members[index];
        if (!isRecord(rawMember)) {
            issues.push('group-member-invalid', 'Each calculation member must be an object.', { role: 'calculation' });
            return issues.fail();
        }
        const member = rawMember as unknown as AppliedMember;
        if (typeof member.slotId !== 'string' || member.slotId.length === 0) {
            issues.push('group-member-invalid', 'Each calculation member requires a private slot identifier.', { role: 'calculation' });
            return issues.fail();
        }
        if (!member.calculation || member.calculation.role !== 'calculation') {
            issues.push('series-role-invalid', 'Each calculation member must use role "calculation".', { role: 'calculation' });
            return issues.fail();
        }
        const calcOutcome = validateReferenceSeries(member.calculation);
        if (!calcOutcome.ok) {
            issues.add(calcOutcome.issues, calcOutcome.omitted);
            return issues.fail();
        }
        if (calcOutcome.value.role !== 'calculation') {
            issues.push('series-role-invalid', 'Each calculation member must use role "calculation".', { role: 'calculation' });
            return issues.fail();
        }
        const calculationValue = calcOutcome.value as CalculationSeries;
        const analysed = analyseReference(canonicalReference, calculationValue);
        if (!analysed.ok) {
            issues.add(analysed.issues, analysed.omitted);
            return issues.fail();
        }
        if (!Array.isArray(member.rows) || !rowsEqual(analysed.value, member.rows)) {
            issues.push(
                'group-rows-inconsistent',
                `Calculation ordinal ${index + 1}: cached rows do not match a fresh analysis of the snapshot data.`,
                { role: 'calculation' }
            );
            return issues.fail();
        }
        canonicalMembers.push({
            member,
            calculation: calculationValue,
            rows: analysed.value
        });
    }

    const rootRecord = encodeSeriesRecord(
        'reference',
        0,
        canonicalReference,
        group.referenceMapping,
        group.referenceTransformations,
        issues
    );
    const calculationRecords: ComparisonSeriesRecord[] = [];
    for (let index = 0; index < canonicalMembers.length; index += 1) {
        const item = canonicalMembers[index];
        const record = encodeSeriesRecord(
            'calculation',
            index + 1,
            item.calculation,
            item.member.mapping,
            item.member.transformations,
            issues
        );
        if (record === undefined) {
            return issues.fail();
        }
        calculationRecords.push(record);
    }
    if (rootRecord === undefined || issues.hasIssues) {
        return issues.fail();
    }
    validateGroupSourceDuplicates([rootRecord, ...calculationRecords], issues);
    if (issues.hasIssues) {
        return issues.fail();
    }

    const metric = view.metric;
    if (typeof metric !== 'string' || !(METRIC_OPTIONS as readonly string[]).includes(metric)) {
        issues.push('view-metric-invalid', 'View metric must be delta, relative or ratio.');
        return issues.fail();
    }
    const x = encodeScaleRecord(view.x, 'X', issues);
    const overlay = encodeScaleRecord(view.overlay, 'Overlay Y', issues);
    const derived = encodeScaleRecord(view.derived, 'Derived Y', issues);
    if (x === undefined || overlay === undefined || derived === undefined) {
        return issues.fail();
    }
    if (typeof view.activeId !== 'string') {
        issues.push('view-active-invalid', 'View active calculation must be a calculation ordinal.');
        return issues.fail();
    }
    const active = resolveViewOrdinal(view.activeId, group, issues, 'active');
    if (active === undefined) {
        return issues.fail();
    }
    if (!Array.isArray(view.visibleIds)) {
        issues.push('view-visible-invalid', 'View visible calculations must be an array of calculation ordinals.');
        return issues.fail();
    }
    const visible: number[] = [];
    const seenVisible = new Set<number>();
    for (const id of view.visibleIds) {
        if (typeof id !== 'string') {
            issues.push('view-visible-invalid', 'View visible calculations must contain calculation ids.');
            return issues.fail();
        }
        if (id === 'reference') {
            continue;
        }
        const ordinal = resolveViewOrdinal(id, group, issues, 'visible');
        if (ordinal === undefined) {
            return issues.fail();
        }
        if (seenVisible.has(ordinal)) {
            issues.push('view-visible-duplicate', `View visible calculations repeat ordinal ${ordinal}.`);
            return issues.fail();
        }
        seenVisible.add(ordinal);
        visible.push(ordinal);
    }
    if (visible.length === 0) {
        issues.push('view-visible-invalid', 'View must keep at least one calculation visible.');
        return issues.fail();
    }
    if (!seenVisible.has(active)) {
        issues.push('view-active-hidden', 'View active calculation must also be visible.');
        return issues.fail();
    }
    if (!Array.isArray(view.uncertaintyIds)) {
        issues.push('view-bars-invalid', 'View uncertainty bars must be an array of source ids.');
        return issues.fail();
    }
    let barsReference = false;
    const barsCalculations: number[] = [];
    const seenBars = new Set<number>();
    const seenBarIds = new Set<string>();
    for (const id of view.uncertaintyIds) {
        if (typeof id !== 'string') {
            issues.push('view-bars-invalid', 'View uncertainty bars must contain source ids.');
            return issues.fail();
        }
        if (seenBarIds.has(id)) {
            issues.push('view-bars-duplicate', `View uncertainty bars repeat source "${id}".`);
            return issues.fail();
        }
        seenBarIds.add(id);
        if (id === 'reference') {
            if (canonicalReference.absoluteStandardUncertainty === undefined) {
                issues.push('view-bars-unavailable', 'Reference uncertainty bars are enabled but no uncertainty is supplied.');
                return issues.fail();
            }
            barsReference = true;
            continue;
        }
        const ordinal = resolveViewOrdinal(id, group, issues, 'bars');
        if (ordinal === undefined) {
            return issues.fail();
        }
        const member = canonicalMembers[ordinal - 1];
        if (member.calculation.absoluteStandardUncertainty === undefined) {
            issues.push(
                'view-bars-unavailable',
                `Calculation ordinal ${ordinal} uncertainty bars are enabled but no uncertainty is supplied.`
            );
            return issues.fail();
        }
        if (seenBars.has(ordinal)) {
            issues.push('view-bars-duplicate', `View uncertainty bars repeat calculation ordinal ${ordinal}.`);
            return issues.fail();
        }
        seenBars.add(ordinal);
        barsCalculations.push(ordinal);
    }
    barsCalculations.sort((left, right) => left - right);

    const encodeSamples = buildPlotScaleSamples(
        canonicalReference,
        canonicalMembers.map((item) => ({ calculation: item.calculation, rows: item.rows })),
        metric,
        { reference: barsReference, calculations: barsCalculations }
    );
    const encodeScaleValidation = validatePlotViewScales({ x: view.x, overlay: view.overlay, derived: view.derived }, encodeSamples);
    if (!encodeScaleValidation.ok) {
        for (const refusal of encodeScaleValidation.refusals) {
            issues.add(refusal.issues, 0);
        }
        if (encodeScaleValidation.refusals.length === 0) {
            issues.push('view-scale-invalid', 'The view scales do not accept the comparison data.');
        }
        return issues.fail();
    }

    const record: ComparisonSessionRecord = {
        format: NUKE_COMPARISON_FORMAT,
        version: NUKE_COMPARISON_VERSION,
        application: { name: 'NukeIDE', version: applicationVersion },
        reference: rootRecord,
        calculations: calculationRecords,
        view: {
            metric,
            x,
            overlay,
            derived,
            active,
            visible,
            bars: { reference: barsReference, calculations: barsCalculations }
        }
    };
    let text: string;
    try {
        text = `${JSON.stringify(record, null, 2)}\n`;
    } catch {
        issues.push('encode-failed', 'The comparison snapshot could not be serialized.');
        return issues.fail();
    }
    const bytes = utf8ByteLength(text);
    if (bytes > NUKE_COMPARISON_MAX_BYTES) {
        issues.push(
            'session-too-large',
            `The serialized comparison snapshot is ${bytes} bytes, exceeding the ${NUKE_COMPARISON_MAX_BYTES}-byte download limit.`
        );
        return issues.fail();
    }
    const identity = JSON.stringify([record.reference, record.calculations, record.view]);
    const discriminator = stableHashHex(identity);
    const referenceSlug = sanitizeFilenamePart(rootRecord.label, 'reference');
    const calculationSlugs = calculationRecords
        .map((entry, index) => sanitizeFilenamePart(entry.label, `calculation-${index + 1}`).slice(0, 24))
        .join('-');
    const filename = `comparison-${referenceSlug}-vs-${calculationSlugs}-${discriminator}.nuke-comparison.json`;
    return deepFreeze({ ok: true as const, value: deepFreeze({ text, bytes, filename }) });
}

// ---------------------------------------------------------------------------
// Decoding helpers
// ---------------------------------------------------------------------------

function decodeDecimalArray(
    raw: unknown,
    fieldLabel: string,
    role: Role | undefined,
    issues: CodecIssueCollector,
    options: { readonly allowEmpty?: boolean; readonly maxLength?: number } = {}
): number[] | undefined {
    if (!Array.isArray(raw)) {
        issues.push('schema-invalid', `${fieldLabel} must be an array of canonical decimal strings.`, role !== undefined ? { role } : {});
        return undefined;
    }
    if (raw.length === 0 && options.allowEmpty !== true) {
        issues.push('grid-empty', `${fieldLabel} must contain at least one value.`, role !== undefined ? { role } : {});
        return undefined;
    }
    const maxLength = options.maxLength ?? REFERENCE_CSV_LIMITS.maxRecords;
    if (raw.length > maxLength) {
        issues.push('series-too-many-rows', `${fieldLabel} may contain at most ${maxLength} rows.`, role !== undefined ? { role } : {});
        return undefined;
    }
    const values: number[] = [];
    for (let index = 0; index < raw.length; index += 1) {
        const token = raw[index];
        const value = parseCanonicalDecimal(token);
        if (value === undefined) {
            const preview = typeof token === 'string' ? token.slice(0, 40) : typeof token;
            issues.push(
                'decimal-invalid',
                `${fieldLabel} row ${index + 1}: expected a canonical lossless decimal string for a finite binary64 value, received ${preview}.`,
                { ...(role !== undefined ? { role } : {}), row: index + 1 }
            );
            return undefined;
        }
        values.push(value);
    }
    return values;
}

function decodeGridRecord(raw: unknown, role: Role, issues: CodecIssueCollector): Grid | undefined {
    if (!isRecord(raw)) {
        issues.push('schema-invalid', 'Grid must be an object.', { role });
        return undefined;
    }
    const kind = raw['kind'];
    if (kind === 'points') {
        if (!checkExactKeys(raw, ['kind', 'x'], [], 'Grid', issues, role)) {
            return undefined;
        }
        const x = decodeDecimalArray(raw['x'], 'Point grid x', role, issues);
        if (x === undefined) {
            return undefined;
        }
        return Object.freeze({ kind: 'points' as const, x: Object.freeze(x) });
    }
    if (kind === 'bins') {
        if (!checkExactKeys(raw, ['kind', 'low', 'high'], [], 'Grid', issues, role)) {
            return undefined;
        }
        const low = decodeDecimalArray(raw['low'], 'Bin lower bounds', role, issues);
        const high = decodeDecimalArray(raw['high'], 'Bin upper bounds', role, issues);
        if (low === undefined || high === undefined) {
            return undefined;
        }
        if (low.length !== high.length) {
            issues.push('grid-bins-length-mismatch', 'Bin lower and upper bound arrays must have the same length.', { role });
            return undefined;
        }
        return Object.freeze({ kind: 'bins' as const, low: Object.freeze(low), high: Object.freeze(high) });
    }
    issues.push('grid-kind-invalid', 'Grid kind must be "points" or "bins".', { role });
    return undefined;
}

function decodeMeaningRecord(raw: unknown, role: Role, hasUncertainty: boolean, issues: CodecIssueCollector): Meaning | undefined {
    if (!checkExactKeys(raw, MEANING_REQUIRED_KEYS, MEANING_OPTIONAL_KEYS, 'Meaning', issues, role)) {
        return undefined;
    }
    const record = raw as Record<string, unknown>;
    const rawMeaning: Record<string, unknown> = {};
    for (const key of MEANING_REQUIRED_KEYS) {
        const value = expectString(record[key], `Meaning ${key}`, issues, role);
        if (value !== undefined) {
            rawMeaning[key] = value;
        }
    }
    for (const key of MEANING_OPTIONAL_KEYS) {
        if (!Object.prototype.hasOwnProperty.call(record, key)) {
            continue;
        }
        const value = record[key];
        if (value === null) {
            if (key === 'uncertaintyMeaning') {
                if (hasUncertainty) {
                    issues.push('uncertainty-meaning-required', 'Supplied uncertainty requires uncertaintyMeaning "absolute-standard".', {
                        role
                    });
                }
                continue;
            }
            issues.push('schema-invalid', `Meaning ${key} must be text when present.`, { role });
            continue;
        }
        if (typeof value !== 'string') {
            issues.push('schema-invalid', `Meaning ${key} must be text.`, { role });
            continue;
        }
        if (key === 'uncertaintyMeaning') {
            if (value.trim().normalize('NFC') !== 'absolute-standard') {
                issues.push('uncertainty-meaning-invalid', 'Only absolute standard uncertainty in y units is supported.', { role });
                continue;
            }
            if (!hasUncertainty) {
                issues.push(
                    'uncertainty-meaning-unexpected',
                    'uncertaintyMeaning must be absent or null unless complete absolute standard uncertainty values are supplied.',
                    { role }
                );
                continue;
            }
            rawMeaning[key] = value;
        } else {
            rawMeaning[key] = value;
        }
    }
    if (hasUncertainty && rawMeaning['uncertaintyMeaning'] !== 'absolute-standard') {
        issues.push('uncertainty-meaning-required', 'Supplied uncertainty requires uncertaintyMeaning "absolute-standard".', { role });
        return undefined;
    }
    const meaningOutcome = validateReferenceMeaning(rawMeaning as unknown as Meaning, role);
    if (!meaningOutcome.ok) {
        issues.add(meaningOutcome.issues, meaningOutcome.omitted);
        return undefined;
    }
    return meaningOutcome.value;
}

interface DecodedSeries {
    readonly ordinal: number;
    readonly role: Role;
    readonly series: ReferenceSeries | CalculationSeries;
    readonly mapping: readonly string[];
    readonly transformations: string;
}

function decodedSeriesDuplicateInput(decoded: DecodedSeries): GroupDuplicateInput {
    const source = decoded.series.source;
    const digest = source.kind === 'csv' ? source.digest : null;
    const run = source.kind === 'csv' ? null : source.run;
    return {
        ordinal: decoded.ordinal,
        role: decoded.role,
        sourceKind: source.kind,
        label: source.label,
        run,
        digest,
        mapping: decoded.mapping
    };
}

function decodeSeriesRecord(
    raw: unknown,
    expectedRole: Role,
    expectedOrdinal: number,
    issues: CodecIssueCollector
): DecodedSeries | undefined {
    if (
        !checkExactKeys(
            raw,
            SERIES_KEYS,
            [],
            `${expectedRole === 'reference' ? 'Reference' : `Calculation ${expectedOrdinal}`} record`,
            issues,
            expectedRole
        )
    ) {
        return undefined;
    }
    const record = raw as Record<string, unknown>;
    const ordinal = record['ordinal'];
    if (!expectIntegerNumber(ordinal) || ordinal !== expectedOrdinal) {
        issues.push('ordinal-invalid', `Expected ordinal ${expectedOrdinal} for the ${expectedRole} record.`, { role: expectedRole });
        return undefined;
    }
    if (record['role'] !== expectedRole) {
        issues.push('series-role-invalid', `Series role must be "${expectedRole}" at ordinal ${expectedOrdinal}.`, { role: expectedRole });
        return undefined;
    }
    const sourceKindRaw = record['sourceKind'];
    if (sourceKindRaw !== 'csv' && sourceKindRaw !== 'pin' && sourceKindRaw !== 'output') {
        issues.push('source-kind-invalid', 'sourceKind must be csv, pin or output.', { role: expectedRole });
        return undefined;
    }
    const sourceKind: SourceKind = sourceKindRaw;
    if (expectedRole === 'reference' && sourceKind !== 'csv') {
        issues.push('source-kind-invalid', 'Reference sources must be local CSV files.', { role: expectedRole });
        return undefined;
    }
    const labelRaw = expectString(record['label'], 'Series label', issues, expectedRole);
    if (labelRaw === undefined) {
        return undefined;
    }
    const evidenceRaw = expectString(record['evidence'], 'Series evidence', issues, expectedRole);
    if (evidenceRaw === undefined) {
        return undefined;
    }
    const allowedEvidence = expectedRole === 'reference' ? EVIDENCE_OPTIONS : CALCULATION_EVIDENCE_OPTIONS;
    if (!(allowedEvidence as readonly string[]).includes(evidenceRaw)) {
        issues.push('source-evidence-invalid', `Unknown evidence class for ${expectedRole}; choose a supported evidence class.`, {
            role: expectedRole
        });
        return undefined;
    }
    const digestRaw = expectNullableString(record['digest'], 'Series digest', issues, expectedRole);
    const runRaw = expectNullableString(record['run'], 'Series run label', issues, expectedRole);
    const citationRaw = expectNullableString(record['citation'], 'Series citation', issues, expectedRole);
    const noteRaw = expectNullableString(record['note'], 'Series note', issues, expectedRole);
    if (digestRaw === undefined || runRaw === undefined || citationRaw === undefined || noteRaw === undefined) {
        return undefined;
    }
    const digest = digestRaw;
    let run: string | null = null;
    if (sourceKind === 'csv') {
        if (digest === null || !/^[0-9a-f]{64}$/.test(digest)) {
            issues.push('source-digest-invalid', 'CSV sources require a full lowercase 64-character SHA-256 digest.', {
                role: expectedRole
            });
            return undefined;
        }
        if (runRaw !== null) {
            issues.push('source-combination-invalid', 'CSV sources must encode run as null.', { role: expectedRole });
            return undefined;
        }
    } else {
        if (digest !== null) {
            issues.push('source-combination-invalid', 'Pin and output sources must encode digest as null.', { role: expectedRole });
            return undefined;
        }
        if (runRaw === null) {
            issues.push('source-run-required', 'Pin and output sources require a sanitized run label.', { role: expectedRole });
            return undefined;
        }
        const safeRun = validateCodecText(runRaw, 'Run context', REFERENCE_TEXT_LIMITS.maxLabel, expectedRole, issues, {
            allowPlaceholder: false,
            rejectPathLike: true
        });
        if (safeRun === undefined) {
            return undefined;
        }
        run = safeRun;
    }
    let citation: string | null = null;
    if (citationRaw !== null) {
        const safeCitation = validateCodecText(citationRaw, 'Citation', REFERENCE_TEXT_LIMITS.maxCitation, expectedRole, issues, {
            allowEmpty: true,
            allowPlaceholder: false
        });
        if (safeCitation === undefined) {
            return undefined;
        }
        citation = safeCitation.length > 0 ? safeCitation : null;
    }
    let note: string | null = null;
    if (noteRaw !== null) {
        const safeNote = validateCodecText(noteRaw, 'Source note', REFERENCE_TEXT_LIMITS.maxNote, expectedRole, issues, {
            allowEmpty: true,
            allowPlaceholder: false
        });
        if (safeNote === undefined) {
            return undefined;
        }
        note = safeNote.length > 0 ? safeNote : null;
    }
    const transformations = validateCodecText(
        record['transformations'],
        'Transformation notes',
        REFERENCE_TEXT_LIMITS.maxNote,
        expectedRole,
        issues,
        { allowEmpty: true, rejectPathLike: true }
    );
    if (transformations === undefined) {
        return undefined;
    }
    const mapping = normalizeMappingLines(record['mapping'], expectedRole, issues);
    if (mapping === undefined) {
        return undefined;
    }
    const rawGrid = record['grid'];
    const grid = decodeGridRecord(rawGrid, expectedRole, issues);
    if (grid === undefined) {
        return undefined;
    }
    const rowCount = grid.kind === 'points' ? grid.x.length : grid.low.length;
    const values = decodeDecimalArray(record['values'], 'Series values', expectedRole, issues);
    if (values === undefined) {
        return undefined;
    }
    if (values.length !== rowCount) {
        issues.push(
            'series-values-length',
            `Series has ${values.length} value(s) for ${rowCount} grid row(s); exact one-to-one rows are required.`,
            {
                role: expectedRole
            }
        );
        return undefined;
    }
    const uncertaintyRaw = record['uncertainty'];
    let uncertainty: readonly number[] | undefined;
    if (uncertaintyRaw !== null) {
        const parsed = decodeDecimalArray(uncertaintyRaw, 'Series uncertainty', expectedRole, issues);
        if (parsed === undefined) {
            return undefined;
        }
        if (parsed.length !== values.length) {
            issues.push('uncertainty-incomplete', 'Supplied uncertainty must contain one complete value per row or be null.', {
                role: expectedRole
            });
            return undefined;
        }
        if (parsed.some((value) => value < 0)) {
            issues.push('uncertainty-negative', 'Absolute standard uncertainty cannot be negative.', { role: expectedRole });
            return undefined;
        }
        uncertainty = parsed;
    }
    const meaning = decodeMeaningRecord(record['meaning'], expectedRole, uncertainty !== undefined, issues);
    if (meaning === undefined) {
        return undefined;
    }
    const placeholderId = `restored-placeholder-${expectedOrdinal}`;
    const sourceRecord: Record<string, unknown> = {
        id: placeholderId,
        kind: sourceKind,
        label: labelRaw,
        evidence: evidenceRaw
    };
    if (digest !== null) {
        sourceRecord.digest = digest;
    }
    if (run !== null) {
        sourceRecord.run = run;
    }
    if (citation !== null) {
        sourceRecord.citation = citation;
    }
    if (note !== null) {
        sourceRecord.note = note;
    }
    const sourceOutcome = validateReferenceSource(sourceRecord as unknown as Source, expectedRole);
    if (!sourceOutcome.ok) {
        issues.add(sourceOutcome.issues, sourceOutcome.omitted);
        return undefined;
    }
    const canonicalSource = sourceOutcome.value;
    if (expectedRole === 'reference' && canonicalSource.kind !== 'csv') {
        issues.push('source-kind-invalid', 'Reference sources must be local CSV files.', { role: expectedRole });
        return undefined;
    }
    const seriesCandidate = {
        role: expectedRole,
        source: canonicalSource,
        meaning,
        grid,
        values: Object.freeze(values),
        ...(uncertainty !== undefined ? { absoluteStandardUncertainty: Object.freeze([...uncertainty]) } : {})
    };
    const seriesOutcome = validateReferenceSeries(seriesCandidate as unknown as ReferenceSeries | CalculationSeries);
    if (!seriesOutcome.ok) {
        issues.add(seriesOutcome.issues, seriesOutcome.omitted);
        return undefined;
    }
    if (seriesOutcome.value.role !== expectedRole) {
        issues.push('series-role-invalid', `Series role must be "${expectedRole}".`, { role: expectedRole });
        return undefined;
    }
    return {
        ordinal,
        role: expectedRole,
        series: seriesOutcome.value,
        mapping: Object.freeze(mapping),
        transformations
    };
}

function decodeScaleRecord(raw: unknown, axisLabel: string, issues: CodecIssueCollector): Scale | undefined {
    if (!isRecord(raw)) {
        issues.push('view-scale-invalid', `${axisLabel} scale must be an object.`);
        return undefined;
    }
    const kind = raw['kind'];
    if (kind === 'linear' || kind === 'log10') {
        if (!checkExactKeys(raw, ['kind'], [], `${axisLabel} scale`, issues)) {
            return undefined;
        }
        return Object.freeze({ kind });
    }
    if (kind === 'symlog') {
        if (!checkExactKeys(raw, ['kind', 'constant'], [], `${axisLabel} scale`, issues)) {
            return undefined;
        }
        const constant = parseCanonicalDecimal(raw['constant']);
        if (constant === undefined || !(constant > 0) || !Number.isFinite(constant)) {
            issues.push(
                'view-scale-invalid',
                `${axisLabel} symlog constant must be a canonical positive finite decimal string in axis units.`
            );
            return undefined;
        }
        return Object.freeze({ kind: 'symlog' as const, constant });
    }
    issues.push('view-scale-invalid', `${axisLabel} scale kind must be linear, log10 or symlog.`);
    return undefined;
}

interface DecodedView {
    readonly metric: Metric;
    readonly x: Scale;
    readonly overlay: Scale;
    readonly derived: Scale;
    readonly active: number;
    readonly visible: readonly number[];
    readonly barsReference: boolean;
    readonly barsCalculations: readonly number[];
}

function decodeOrdinalList(
    raw: unknown,
    fieldLabel: string,
    calculationCount: number,
    issues: CodecIssueCollector,
    options: { readonly allowEmpty?: boolean } = {}
): number[] | undefined {
    if (!Array.isArray(raw)) {
        issues.push('view-ordinal-invalid', `${fieldLabel} must be an array of calculation ordinals.`);
        return undefined;
    }
    if (raw.length === 0 && options.allowEmpty !== true) {
        issues.push('view-ordinal-invalid', `${fieldLabel} must not be empty.`);
        return undefined;
    }
    const ordinals: number[] = [];
    const seen = new Set<number>();
    for (const entry of raw) {
        if (!expectIntegerNumber(entry) || entry < 1 || entry > calculationCount) {
            issues.push('view-ordinal-invalid', `${fieldLabel} must contain calculation ordinals in 1..${calculationCount}.`);
            return undefined;
        }
        if (seen.has(entry)) {
            issues.push('view-ordinal-duplicate', `${fieldLabel} repeats calculation ordinal ${entry}.`);
            return undefined;
        }
        seen.add(entry);
        ordinals.push(entry);
    }
    return ordinals;
}

function decodeViewRecord(raw: unknown, calculationCount: number, issues: CodecIssueCollector): DecodedView | undefined {
    if (!checkExactKeys(raw, VIEW_KEYS, [], 'View', issues)) {
        return undefined;
    }
    const record = raw as Record<string, unknown>;
    const metric = record['metric'];
    if (typeof metric !== 'string' || !(METRIC_OPTIONS as readonly string[]).includes(metric)) {
        issues.push('view-metric-invalid', 'View metric must be delta, relative or ratio.');
        return undefined;
    }
    const x = decodeScaleRecord(record['x'], 'X', issues);
    const overlay = decodeScaleRecord(record['overlay'], 'Overlay Y', issues);
    const derived = decodeScaleRecord(record['derived'], 'Derived Y', issues);
    if (x === undefined || overlay === undefined || derived === undefined) {
        return undefined;
    }
    const active = record['active'];
    if (!expectIntegerNumber(active) || active < 1 || active > calculationCount) {
        issues.push('view-active-invalid', `View active must be a calculation ordinal in 1..${calculationCount}.`);
        return undefined;
    }
    const visible = decodeOrdinalList(record['visible'], 'View visible', calculationCount, issues);
    if (visible === undefined) {
        return undefined;
    }
    if (!visible.includes(active)) {
        issues.push('view-active-hidden', 'View active calculation ordinals must also be listed in visible.');
        return undefined;
    }
    const barsRaw = record['bars'];
    if (!checkExactKeys(barsRaw, BARS_KEYS, [], 'View bars', issues)) {
        return undefined;
    }
    const barsRecord = barsRaw as Record<string, unknown>;
    if (typeof barsRecord['reference'] !== 'boolean') {
        issues.push('view-bars-invalid', 'View bars.reference must be a boolean.');
        return undefined;
    }
    const barsCalculations = decodeOrdinalList(barsRecord['calculations'], 'View bars.calculations', calculationCount, issues, {
        allowEmpty: true
    });
    if (barsCalculations === undefined) {
        return undefined;
    }
    return {
        metric: metric as Metric,
        x,
        overlay,
        derived,
        active,
        visible: Object.freeze(visible),
        barsReference: barsRecord['reference'],
        barsCalculations: Object.freeze(barsCalculations)
    };
}

function buildPlotScaleSamples(
    reference: ReferenceSeries,
    members: readonly { readonly calculation: CalculationSeries; readonly rows: readonly Row[] }[],
    metric: Metric,
    bars: { readonly reference: boolean; readonly calculations: readonly number[] }
): PlotScaleSamples {
    const x: ScaleSample[] = [];
    const overlay: ScaleSample[] = [];
    const derived: ScaleSample[] = [];

    const appendGrid = (grid: Grid): void => {
        if (grid.kind === 'points') {
            for (let index = 0; index < grid.x.length; index += 1) {
                x.push({ value: grid.x[index], series: 'coordinate', row: index + 1, role: 'coordinate' });
            }
        } else {
            for (let index = 0; index < grid.low.length; index += 1) {
                x.push({ value: grid.low[index], series: 'coordinate', row: index + 1, role: 'lower-bound' });
                x.push({ value: grid.high[index], series: 'coordinate', row: index + 1, role: 'upper-bound' });
            }
        }
    };
    appendGrid(reference.grid);

    const appendOverlay = (
        seriesLabel: string,
        values: readonly number[],
        uncertainty: readonly number[] | undefined,
        barsEnabled: boolean
    ): void => {
        for (let index = 0; index < values.length; index += 1) {
            const row = index + 1;
            const value = values[index];
            overlay.push({ value, series: seriesLabel, row, role: 'value' });
            if (barsEnabled && uncertainty !== undefined) {
                const magnitude = Math.abs(uncertainty[index]);
                overlay.push({ value: value - magnitude, series: seriesLabel, row, role: 'lower-endpoint' });
                overlay.push({ value: value + magnitude, series: seriesLabel, row, role: 'upper-endpoint' });
            }
        }
    };
    appendOverlay('reference', reference.values, reference.absoluteStandardUncertainty, bars.reference);
    for (let index = 0; index < members.length; index += 1) {
        const member = members[index];
        appendOverlay(
            `calculation-${index + 1}`,
            member.calculation.values,
            member.calculation.absoluteStandardUncertainty,
            bars.calculations.includes(index + 1)
        );
    }

    for (let memberIndex = 0; memberIndex < members.length; memberIndex += 1) {
        const rows = members[memberIndex].rows;
        for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
            const entry = rows[rowIndex][metric];
            if (entry.value !== null && Number.isFinite(entry.value) && entry.reason === undefined) {
                derived.push({
                    value: entry.value,
                    series: `calculation-${memberIndex + 1}`,
                    row: rowIndex + 1,
                    role: 'metric'
                });
            }
        }
    }
    return { x, overlay, derived };
}

let restoredIdCounter = 0;

function allocateFreshId(kind: 'source' | 'slot', generator: (() => string) | undefined, used: Set<string>): string {
    let candidate: string | undefined;
    if (generator) {
        try {
            const value = generator();
            if (typeof value === 'string' && value.length > 0) {
                candidate = value;
            }
        } catch {
            candidate = undefined;
        }
    }
    if (candidate === undefined) {
        restoredIdCounter += 1;
        candidate = `restored-${kind}-${restoredIdCounter}`;
    }
    if (used.has(candidate)) {
        let suffix = 2;
        while (used.has(`${candidate}-${suffix}`)) {
            suffix += 1;
        }
        candidate = `${candidate}-${suffix}`;
    }
    if (codePointLength(candidate) > NUKE_COMPARISON_SOURCE_ID_LIMIT || hasForbiddenControlOrDirection(candidate)) {
        restoredIdCounter += 1;
        candidate = `restored-${kind}-${restoredIdCounter}`;
        while (used.has(candidate)) {
            restoredIdCounter += 1;
            candidate = `restored-${kind}-${restoredIdCounter}`;
        }
    }
    used.add(candidate);
    return candidate;
}

function cloneSeriesWithFreshId(
    validated: ReferenceSeries | CalculationSeries,
    sourceId: string,
    role: Role
): ReferenceSeries | CalculationSeries {
    const source = validated.source;
    const freshSource: ReferenceSource | CalculationSource = Object.freeze({
        ...source,
        id: sourceId
    }) as ReferenceSource | CalculationSource;
    const base = {
        role,
        source: freshSource,
        meaning: validated.meaning,
        grid: validated.grid,
        values: validated.values,
        ...(validated.absoluteStandardUncertainty !== undefined
            ? { absoluteStandardUncertainty: validated.absoluteStandardUncertainty }
            : {})
    };
    return Object.freeze(base) as ReferenceSeries | CalculationSeries;
}

function computeRestoredFingerprint(
    reference: ReferenceSeries,
    members: readonly AppliedMember[],
    referenceMapping: readonly string[],
    referenceTransformations: string
): string {
    const content = JSON.stringify({
        version: 1,
        reference: {
            source: {
                kind: reference.source.kind,
                label: reference.source.label,
                evidence: reference.source.evidence,
                digest: reference.source.digest,
                run: undefined,
                citation: reference.source.citation,
                note: reference.source.note
            },
            meaning: reference.meaning,
            grid: reference.grid,
            values: reference.values,
            uncertainty: reference.absoluteStandardUncertainty,
            mapping: referenceMapping,
            transformations: referenceTransformations
        },
        calculations: members.map((member) => ({
            source: {
                kind: member.calculation.source.kind,
                label: member.calculation.source.label,
                evidence: member.calculation.source.evidence,
                digest: member.calculation.source.kind === 'csv' ? member.calculation.source.digest : undefined,
                run:
                    member.calculation.source.kind === 'pin' || member.calculation.source.kind === 'output'
                        ? member.calculation.source.run
                        : undefined,
                citation: member.calculation.source.citation,
                note: member.calculation.source.note
            },
            meaning: member.calculation.meaning,
            grid: member.calculation.grid,
            values: member.calculation.values,
            uncertainty: member.calculation.absoluteStandardUncertainty,
            mapping: member.mapping,
            transformations: member.transformations
        }))
    });
    return `restored-snapshot-${stableHashHex(content)}`;
}

// ---------------------------------------------------------------------------
// Public decode API
// ---------------------------------------------------------------------------

/**
 * Strictly decode a portable v1 comparison snapshot into a fresh detached group,
 * view and preview. Inputs are never mutated; any error returns no partial group.
 */
export function decodeComparisonSession(
    input: string | Uint8Array,
    options: DecodeComparisonOptions = {}
): Outcome<DecodedComparisonSession> {
    const issues = new CodecIssueCollector();
    let text: string;
    let actualBytes: number;
    if (typeof input === 'string') {
        text = input;
        actualBytes = utf8ByteLength(input);
        if (actualBytes > NUKE_COMPARISON_MAX_BYTES) {
            issues.push(
                'session-too-large',
                `The input is ${actualBytes} bytes, exceeding the ${NUKE_COMPARISON_MAX_BYTES}-byte import limit.`
            );
            return issues.fail();
        }
    } else if (input instanceof Uint8Array) {
        actualBytes = input.byteLength;
        if (actualBytes > NUKE_COMPARISON_MAX_BYTES) {
            issues.push(
                'session-too-large',
                `The input is ${actualBytes} bytes, exceeding the ${NUKE_COMPARISON_MAX_BYTES}-byte import limit.`
            );
            return issues.fail();
        }
        try {
            text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(input);
        } catch {
            issues.push('utf8-invalid', 'The comparison file is not valid UTF-8.');
            return issues.fail();
        }
    } else {
        issues.push('input-invalid', 'Comparison input must be UTF-8 text or bytes.');
        return issues.fail();
    }
    if (options !== undefined && options !== null) {
        if (typeof options !== 'object') {
            issues.push('options-invalid', 'Decode options must be an object.');
            return issues.fail();
        }
        if (options.nextId !== undefined && typeof options.nextId !== 'function') {
            issues.push('options-invalid', 'Decode option nextId must be a function.');
            return issues.fail();
        }
        if (
            options.revision !== undefined &&
            (typeof options.revision !== 'number' || !Number.isSafeInteger(options.revision) || options.revision < 0)
        ) {
            issues.push('revision-invalid', 'Decode option revision must be a nonnegative safe integer.');
            return issues.fail();
        }
    }
    const parsed = parseStrictJson(text);
    if (!parsed.ok) {
        issues.push(parsed.code, parsed.message);
        return issues.fail();
    }
    if (!checkExactKeys(parsed.value, ROOT_KEYS, [], 'Comparison root', issues)) {
        return issues.fail();
    }
    const root = parsed.value as Record<string, unknown>;
    if (root['format'] !== NUKE_COMPARISON_FORMAT) {
        issues.push('format-invalid', `Comparison format must be "${NUKE_COMPARISON_FORMAT}".`);
    }
    const version = root['version'];
    if (version !== NUKE_COMPARISON_VERSION) {
        if (typeof version === 'number' && Number.isInteger(version) && version !== NUKE_COMPARISON_VERSION) {
            issues.push('version-unsupported', `Unsupported comparison version ${version}; only version 1 is supported.`);
        } else {
            issues.push('version-invalid', 'Comparison version must be the number 1.');
        }
    }
    const applicationRaw = root['application'];
    let applicationVersion: string | undefined;
    if (!checkExactKeys(applicationRaw, APPLICATION_KEYS, [], 'Application', issues)) {
        // continue collecting bounded issues below
    } else {
        const application = applicationRaw as Record<string, unknown>;
        if (application['name'] !== 'NukeIDE') {
            issues.push('application-invalid', 'Application name must be "NukeIDE".');
        }
        applicationVersion = validateApplicationVersion(application['version'], issues);
    }

    const reference = decodeSeriesRecord(root['reference'], 'reference', 0, issues);
    const calculationsRaw = root['calculations'];
    let calculationCount = 0;
    const calculations: DecodedSeries[] = [];
    if (!Array.isArray(calculationsRaw)) {
        issues.push('schema-invalid', 'Calculations must be an array of 1-3 series records.');
    } else if (calculationsRaw.length < 1 || calculationsRaw.length > NUKE_COMPARISON_MAX_CALCULATIONS) {
        issues.push('calculations-invalid', `Calculations must contain 1-${NUKE_COMPARISON_MAX_CALCULATIONS} series records.`);
    } else {
        calculationCount = calculationsRaw.length;
        for (let index = 0; index < calculationsRaw.length; index += 1) {
            const decoded = decodeSeriesRecord(calculationsRaw[index], 'calculation', index + 1, issues);
            if (decoded !== undefined) {
                calculations.push(decoded);
            }
        }
    }
    const view = calculationCount > 0 ? decodeViewRecord(root['view'], calculationCount, issues) : (undefined as DecodedView | undefined);
    if (issues.hasIssues) {
        return issues.fail();
    }
    if (reference === undefined || view === undefined || calculations.length !== calculationCount) {
        issues.push('schema-invalid', 'Comparison snapshot is incomplete.');
        return issues.fail();
    }
    if (reference.series.role !== 'reference') {
        issues.push('series-role-invalid', 'Reference series must use role "reference".', { role: 'reference' });
        return issues.fail();
    }
    const referenceSeries = reference.series as ReferenceSeries;
    const duplicateInputs: GroupDuplicateInput[] = [
        decodedSeriesDuplicateInput(reference),
        ...calculations.map(decodedSeriesDuplicateInput)
    ];
    validateGroupSourceDuplicates(duplicateInputs, issues);
    if (issues.hasIssues) {
        return issues.fail();
    }
    const members: Array<{
        readonly decoded: DecodedSeries;
        readonly calculation: CalculationSeries;
        readonly rows: readonly Row[];
    }> = [];
    for (const decoded of calculations) {
        const calcSeries = decoded.series as CalculationSeries;
        const analysed = analyseReference(referenceSeries, calcSeries);
        if (!analysed.ok) {
            issues.add(analysed.issues, analysed.omitted);
            return issues.fail();
        }
        members.push({ decoded, calculation: calcSeries, rows: analysed.value });
    }
    if (view.barsReference && referenceSeries.absoluteStandardUncertainty === undefined) {
        issues.push('view-bars-unavailable', 'Reference uncertainty bars are enabled but no uncertainty is supplied.');
    }
    for (const ordinal of view.barsCalculations) {
        const member = members[ordinal - 1];
        if (member.calculation.absoluteStandardUncertainty === undefined) {
            issues.push(
                'view-bars-unavailable',
                `Calculation ordinal ${ordinal} uncertainty bars are enabled but no uncertainty is supplied.`
            );
        }
    }
    const scaleSamples = buildPlotScaleSamples(
        referenceSeries,
        members.map((member) => ({ calculation: member.calculation, rows: member.rows })),
        view.metric,
        { reference: view.barsReference, calculations: view.barsCalculations }
    );
    const scaleValidation = validatePlotViewScales({ x: view.x, overlay: view.overlay, derived: view.derived }, scaleSamples);
    if (!scaleValidation.ok) {
        for (const refusal of scaleValidation.refusals) {
            issues.add(refusal.issues, 0);
        }
        if (scaleValidation.refusals.length === 0) {
            issues.push('view-scale-invalid', 'The restored view scales do not accept the restored data.');
        }
    }
    if (issues.hasIssues) {
        return issues.fail();
    }

    const usedIds = new Set<string>();
    const generator = typeof options?.nextId === 'function' ? options.nextId : undefined;
    const referenceSourceId = allocateFreshId('source', generator, usedIds);
    const freshReference = cloneSeriesWithFreshId(referenceSeries, referenceSourceId, 'reference') as ReferenceSeries;
    const freshMembers: AppliedMember[] = [];
    for (let index = 0; index < members.length; index += 1) {
        const item = members[index];
        const sourceId = allocateFreshId('source', generator, usedIds);
        const slotId = allocateFreshId('slot', generator, usedIds);
        const calculation = cloneSeriesWithFreshId(item.calculation, sourceId, 'calculation') as CalculationSeries;
        freshMembers.push(
            Object.freeze({
                slotId,
                calculation,
                rows: item.rows,
                mapping: item.decoded.mapping,
                transformations: item.decoded.transformations
            })
        );
    }
    const referenceMapping = reference.mapping;
    const referenceTransformations = reference.transformations;
    const revision = options?.revision ?? 1;
    const draftFingerprint = computeRestoredFingerprint(freshReference, freshMembers, referenceMapping, referenceTransformations);
    const group = deepFreeze({
        reference: freshReference,
        referenceMapping,
        referenceTransformations,
        members: Object.freeze(freshMembers),
        revision,
        draftFingerprint
    }) as AppliedGroup;

    const slotIds = freshMembers.map((member) => member.slotId);
    const visibleIds = view.visible.map((ordinal) => slotIds[ordinal - 1]);
    const uncertaintyIds: string[] = [];
    if (view.barsReference) {
        uncertaintyIds.push('reference');
    }
    for (const ordinal of view.barsCalculations) {
        uncertaintyIds.push(slotIds[ordinal - 1]);
    }
    const freshView: PlotView = deepFreeze({
        metric: view.metric,
        x: view.x,
        overlay: view.overlay,
        derived: view.derived,
        activeId: slotIds[view.active - 1],
        visibleIds: Object.freeze(visibleIds),
        uncertaintyIds: Object.freeze(uncertaintyIds)
    });

    const preview: ComparisonSessionPreview = deepFreeze({
        referenceLabel: freshReference.source.label,
        calculationLabels: Object.freeze(freshMembers.map((member) => member.calculation.source.label)),
        rowCount: freshReference.values.length,
        evidence: Object.freeze([freshReference.source.evidence, ...freshMembers.map((member) => member.calculation.source.evidence)]),
        bytes: actualBytes,
        applicationVersion: applicationVersion ?? NUKE_COMPARISON_DEFAULT_APPLICATION_VERSION
    });
    return deepFreeze({
        ok: true as const,
        value: deepFreeze({ group, view: freshView, preview })
    });
}
