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
 * Bounded single-pass CSV parsing and strict numeric column mapping.
 *
 * The scanner uses explicit quote states instead of splitting on commas. Only
 * explicitly mapped columns are parsed as numbers; unselected text stays
 * inert. Failures are bounded, structured and never echo raw field values.
 */

import type {
    CalculationSeries,
    CalculationSource,
    Grid,
    Issue,
    Mapping,
    Meaning,
    Outcome,
    ParsedCsv,
    ParsedCsvRecord,
    ReferenceSeries,
    ReferenceSource,
    Role,
    Series,
    Source
} from './reference-types';
import { REFERENCE_CSV_LIMITS, isSamplingCompatibleWithGrid } from './reference-types';
import { isUnsafeReferenceNumber, normalizeReferenceText, validateReferenceMeaning, validateReferenceSource } from './reference-metadata';

export { REFERENCE_CSV_LIMITS };

class IssueCollector {
    readonly issues: Issue[] = [];
    omitted = 0;

    push(issue: Issue): void {
        if (this.issues.length < REFERENCE_CSV_LIMITS.maxIssues) {
            this.issues.push(Object.freeze({ ...issue }));
        } else {
            this.omitted += 1;
        }
    }

    get hasIssues(): boolean {
        return this.issues.length > 0;
    }

    fail<T>(): Outcome<T> {
        return { ok: false, issues: Object.freeze(this.issues.slice()), omitted: this.omitted };
    }
}

function addBoundedIssues(collector: IssueCollector, issues: readonly Issue[], omitted: number): void {
    for (const issue of issues) {
        collector.push(issue);
    }
    collector.omitted += omitted;
}

function parseFailure(code: string, message: string, row?: number, column?: number): Outcome<ParsedCsv> {
    const issue: Issue = Object.freeze({
        code,
        message,
        ...(row !== undefined ? { row } : {}),
        ...(column !== undefined ? { column } : {})
    });
    return { ok: false, issues: Object.freeze([issue]), omitted: 0 };
}

interface ScannedRecord {
    readonly cells: readonly string[];
    readonly next: number;
    readonly consumedNewline: boolean;
    readonly blank: boolean;
}

type ScanRecordResult = { readonly ok: true; readonly record: ScannedRecord } | { readonly ok: false; readonly issue: Issue };

function recordIssue(code: string, message: string, row: number, column: number): ScanRecordResult {
    return {
        ok: false,
        issue: Object.freeze({ code, message, row, column })
    };
}

function scanRecord(text: string, start: number, isHeader: boolean, expectedFields: number | undefined, line: number): ScanRecordResult {
    const length = text.length;
    let position = start;
    const cells: string[] = [];
    let field = '';
    let fieldCodePoints = 0;
    let anyQuote = false;
    let hadDelimiter = false;

    const columnNumber = (): number => cells.length + 1;

    const append = (codeUnit: number, column: number): Issue | undefined => {
        if (codeUnit < 0xdc00 || codeUnit > 0xdfff) {
            fieldCodePoints += 1;
        }
        if (fieldCodePoints > REFERENCE_CSV_LIMITS.maxFieldLength) {
            return {
                code: 'csv-field-too-long',
                message: `Line ${line}, column ${column}: a field exceeds the ${REFERENCE_CSV_LIMITS.maxFieldLength}-character limit.`,
                row: line,
                column
            };
        }
        return undefined;
    };

    const beginField = (): 'unquoted' | 'quoted' => {
        if (position < length && text.charCodeAt(position) === 34) {
            anyQuote = true;
            position += 1;
            return 'quoted';
        }
        return 'unquoted';
    };

    const pushField = (): void => {
        cells.push(field);
        field = '';
        fieldCodePoints = 0;
    };

    let quoteState: 'unquoted' | 'quoted' | 'after' = beginField();
    while (true) {
        if (quoteState === 'quoted') {
            if (position >= length) {
                return recordIssue(
                    'csv-unterminated-quote',
                    `Line ${line}, column ${columnNumber()}: a quoted field is not closed before the end of the file.`,
                    line,
                    columnNumber()
                );
            }
            const code = text.charCodeAt(position);
            if (code === 0) {
                return recordIssue(
                    'csv-nul',
                    `Line ${line}, column ${columnNumber()}: the CSV contains a NUL character, which is not allowed.`,
                    line,
                    columnNumber()
                );
            }
            if (code === 34) {
                if (position + 1 < length && text.charCodeAt(position + 1) === 34) {
                    const issue = append(34, columnNumber());
                    if (issue) {
                        return { ok: false, issue: Object.freeze(issue) };
                    }
                    field += '"';
                    position += 2;
                } else {
                    quoteState = 'after';
                    position += 1;
                }
                continue;
            }
            if (code === 10) {
                return recordIssue(
                    'csv-embedded-newline',
                    `Line ${line}, column ${columnNumber()}: embedded newlines inside quoted fields are not accepted.`,
                    line,
                    columnNumber()
                );
            }
            if (code === 13) {
                if (position + 1 < length && text.charCodeAt(position + 1) === 10) {
                    return recordIssue(
                        'csv-embedded-newline',
                        `Line ${line}, column ${columnNumber()}: embedded newlines inside quoted fields are not accepted.`,
                        line,
                        columnNumber()
                    );
                }
                return recordIssue(
                    'csv-bare-cr',
                    `Line ${line}, column ${columnNumber()}: use LF or CRLF line endings; a bare carriage return was found.`,
                    line,
                    columnNumber()
                );
            }
            const issue = append(code, columnNumber());
            if (issue) {
                return { ok: false, issue: Object.freeze(issue) };
            }
            field += text[position];
            position += 1;
            continue;
        }

        if (quoteState === 'after') {
            if (position >= length) {
                pushField();
                break;
            }
            const code = text.charCodeAt(position);
            if (code === 0) {
                return recordIssue(
                    'csv-nul',
                    `Line ${line}, column ${columnNumber()}: the CSV contains a NUL character, which is not allowed.`,
                    line,
                    columnNumber()
                );
            }
            if (code === 44) {
                pushField();
                hadDelimiter = true;
                const nextColumn = cells.length + 1;
                if (isHeader && nextColumn > REFERENCE_CSV_LIMITS.maxHeaders) {
                    return recordIssue(
                        'csv-too-many-headers',
                        `Line ${line}: the header has more than ${REFERENCE_CSV_LIMITS.maxHeaders} columns.`,
                        line,
                        nextColumn
                    );
                }
                if (!isHeader && expectedFields !== undefined && nextColumn > expectedFields) {
                    return recordIssue(
                        'csv-field-count',
                        `Line ${line}: this row has more fields than the ${expectedFields} header columns.`,
                        line,
                        nextColumn
                    );
                }
                position += 1;
                quoteState = beginField();
                continue;
            }
            if (code === 10) {
                pushField();
                position += 1;
                break;
            }
            if (code === 13) {
                if (position + 1 < length && text.charCodeAt(position + 1) === 10) {
                    pushField();
                    position += 2;
                    break;
                }
                return recordIssue(
                    'csv-bare-cr',
                    `Line ${line}, column ${columnNumber()}: use LF or CRLF line endings; a bare carriage return was found.`,
                    line,
                    columnNumber()
                );
            }
            return recordIssue(
                'csv-junk-after-quote',
                `Line ${line}, column ${columnNumber()}: unexpected text follows a closing quote; use a comma, newline or end of file.`,
                line,
                columnNumber()
            );
        }

        if (quoteState === 'unquoted') {
            if (position >= length) {
                pushField();
                break;
            }
            const code = text.charCodeAt(position);
            if (code === 0) {
                return recordIssue(
                    'csv-nul',
                    `Line ${line}, column ${columnNumber()}: the CSV contains a NUL character, which is not allowed.`,
                    line,
                    columnNumber()
                );
            }
            if (code === 44) {
                pushField();
                hadDelimiter = true;
                const nextColumn = cells.length + 1;
                if (isHeader && nextColumn > REFERENCE_CSV_LIMITS.maxHeaders) {
                    return recordIssue(
                        'csv-too-many-headers',
                        `Line ${line}: the header has more than ${REFERENCE_CSV_LIMITS.maxHeaders} columns.`,
                        line,
                        nextColumn
                    );
                }
                if (!isHeader && expectedFields !== undefined && nextColumn > expectedFields) {
                    return recordIssue(
                        'csv-field-count',
                        `Line ${line}: this row has more fields than the ${expectedFields} header columns.`,
                        line,
                        nextColumn
                    );
                }
                position += 1;
                quoteState = beginField();
                continue;
            }
            if (code === 10) {
                pushField();
                position += 1;
                break;
            }
            if (code === 13) {
                if (position + 1 < length && text.charCodeAt(position + 1) === 10) {
                    pushField();
                    position += 2;
                    break;
                }
                return recordIssue(
                    'csv-bare-cr',
                    `Line ${line}, column ${columnNumber()}: use LF or CRLF line endings; a bare carriage return was found.`,
                    line,
                    columnNumber()
                );
            }
            if (code === 34) {
                return recordIssue(
                    'csv-unexpected-quote',
                    `Line ${line}, column ${columnNumber()}: a quote starts inside an unquoted field; quote the whole field instead.`,
                    line,
                    columnNumber()
                );
            }
            const issue = append(code, columnNumber());
            if (issue) {
                return { ok: false, issue: Object.freeze(issue) };
            }
            field += text[position];
            position += 1;
        }
    }

    const blank = cells.length === 1 && !hadDelimiter && !anyQuote && cells[0].trim().length === 0;
    return {
        ok: true,
        record: {
            cells: Object.freeze(cells),
            next: position,
            consumedNewline: position > start && text.charCodeAt(position - 1) === 10,
            blank
        }
    };
}

/**
 * Parse bounded reference CSV bytes. Leading `#` comments are accepted only
 * before the header when enabled; comments after the header are always rejected.
 */
export function parseReferenceCsv(bytes: Uint8Array, options: { readonly leadingComments: boolean }): Outcome<ParsedCsv> {
    if (bytes.byteLength > REFERENCE_CSV_LIMITS.maxBytes) {
        return parseFailure('csv-too-large', `The CSV is larger than the ${REFERENCE_CSV_LIMITS.maxBytes}-byte (1 MiB) limit.`);
    }
    let text: string;
    try {
        text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
        return parseFailure('csv-invalid-utf8', 'The file is not valid UTF-8 text.');
    }
    if (text.startsWith('\ufeff')) {
        text = text.slice(1);
    }
    if (text.length > REFERENCE_CSV_LIMITS.maxBytes) {
        return parseFailure(
            'csv-too-large',
            `The decoded CSV is larger than the ${REFERENCE_CSV_LIMITS.maxBytes}-character (1 MiB) limit.`
        );
    }

    const length = text.length;
    let position = 0;
    let line = 1;
    let commentCount = 0;
    while (position < length && text[position] === '#') {
        if (!options.leadingComments) {
            return parseFailure(
                'csv-comment-disabled',
                'Leading "#" comment lines are accepted only when leading comments are explicitly enabled.',
                line
            );
        }
        commentCount += 1;
        if (commentCount > REFERENCE_CSV_LIMITS.maxLeadingComments) {
            return parseFailure(
                'csv-too-many-comments',
                `At most ${REFERENCE_CSV_LIMITS.maxLeadingComments} leading comment lines are allowed.`,
                line
            );
        }
        while (position < length) {
            const code = text.charCodeAt(position);
            if (code === 0) {
                return parseFailure('csv-nul', 'The CSV contains a NUL character, which is not allowed.', line);
            }
            if (code === 13) {
                if (position + 1 < length && text.charCodeAt(position + 1) === 10) {
                    position += 2;
                    line += 1;
                    break;
                }
                return parseFailure('csv-bare-cr', 'Use LF or CRLF line endings; a bare carriage return was found.', line);
            }
            if (code === 10) {
                position += 1;
                line += 1;
                break;
            }
            position += 1;
        }
    }

    if (position >= length) {
        return parseFailure('csv-missing-header', 'A CSV header row is required.', line);
    }

    let headers: readonly string[] | undefined;
    let expectedFields: number | undefined;
    const records: ParsedCsvRecord[] = [];
    const maxRecords = REFERENCE_CSV_LIMITS.maxRecords;

    while (position < length) {
        const isHeader = headers === undefined;
        if (!isHeader && text.charCodeAt(position) === 35) {
            return parseFailure('csv-comment-misplaced', `Line ${line}: "#" comment lines are allowed only before the header row.`, line);
        }
        if (!isHeader && records.length >= maxRecords) {
            return parseFailure(
                'csv-too-many-records',
                `The CSV contains more than ${maxRecords} data records; shorten or split the file.`,
                line
            );
        }
        const scanned = scanRecord(text, position, isHeader, expectedFields, line);
        if (!scanned.ok) {
            return { ok: false, issues: Object.freeze([Object.freeze(scanned.issue)]), omitted: 0 };
        }
        const { cells, next, consumedNewline, blank } = scanned.record;
        if (blank) {
            return parseFailure('csv-blank-row', `Line ${line}: blank rows are not allowed; remove empty lines.`, line);
        }
        if (isHeader) {
            const collector = new IssueCollector();
            const normalizedHeaders: string[] = [];
            const seen = new Map<string, number>();
            for (let index = 0; index < cells.length; index++) {
                const normalized = normalizeReferenceText(cells[index]);
                normalizedHeaders.push(normalized);
                if (normalized.length === 0) {
                    collector.push({
                        code: 'csv-header-empty',
                        row: line,
                        column: index + 1,
                        message: `Header column ${index + 1} is empty after trimming.`
                    });
                    continue;
                }
                if (Array.from(normalized).length > REFERENCE_CSV_LIMITS.maxHeaderLength) {
                    collector.push({
                        code: 'csv-header-too-long',
                        row: line,
                        column: index + 1,
                        message: `Header column ${index + 1} exceeds the ${REFERENCE_CSV_LIMITS.maxHeaderLength}-character limit.`
                    });
                }
                if (seen.has(normalized)) {
                    collector.push({
                        code: 'csv-header-duplicate',
                        row: line,
                        column: index + 1,
                        message: `Header column ${index + 1} duplicates an earlier column heading after trimming and Unicode NFC normalization.`
                    });
                } else {
                    seen.set(normalized, index);
                }
            }
            if (collector.hasIssues) {
                return collector.fail();
            }
            headers = Object.freeze(normalizedHeaders);
            expectedFields = normalizedHeaders.length;
        } else {
            if (cells.length !== expectedFields) {
                return parseFailure(
                    'csv-field-count',
                    `Line ${line}: this row has ${cells.length} field${cells.length === 1 ? '' : 's'}; expected ${expectedFields}.`,
                    line
                );
            }
            records.push(
                Object.freeze({
                    line,
                    cells
                })
            );
        }
        position = next;
        if (consumedNewline) {
            line += 1;
        }
    }

    if (headers === undefined) {
        return parseFailure('csv-missing-header', 'A CSV header row is required.');
    }
    if (records.length === 0) {
        return parseFailure('csv-no-records', 'The CSV has a header but no data records.');
    }
    return {
        ok: true,
        value: Object.freeze({
            headers,
            records: Object.freeze(records.slice()),
            commentCount
        })
    };
}

const STRICT_DECIMAL_TOKEN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

type NumericFailure = 'blank' | 'format' | 'overflow' | 'underflow' | 'negative-uncertainty' | 'unsafe-integer';

type StrictNumberResult =
    { readonly ok: true; readonly value: number } | { readonly ok: false; readonly failure: NumericFailure; readonly value?: number };

function parseStrictNumber(raw: string, uncertainty: boolean): StrictNumberResult {
    const token = raw.trim();
    if (token.length === 0) {
        return { ok: false, failure: 'blank' };
    }
    if (!STRICT_DECIMAL_TOKEN.test(token)) {
        return { ok: false, failure: 'format' };
    }
    const value = Number(token);
    if (!Number.isFinite(value)) {
        return { ok: false, failure: 'overflow' };
    }
    const mantissa = token.replace(/^[+-]/, '').split(/[eE]/)[0];
    if (value === 0 && /[1-9]/.test(mantissa)) {
        return { ok: false, failure: 'underflow' };
    }
    if (uncertainty && value < 0) {
        return { ok: false, failure: 'negative-uncertainty' };
    }
    if (isUnsafeReferenceNumber(value)) {
        return { ok: false, failure: 'unsafe-integer', value: value === 0 ? 0 : value };
    }
    return { ok: true, value: value === 0 ? 0 : value };
}

function numericFailureCode(failure: NumericFailure): string {
    switch (failure) {
        case 'blank':
            return 'value-blank';
        case 'format':
            return 'value-format';
        case 'overflow':
            return 'value-overflow';
        case 'underflow':
            return 'value-underflow';
        case 'negative-uncertainty':
            return 'value-uncertainty-negative';
        case 'unsafe-integer':
            return 'value-unsafe-integer';
    }
}

function gridSamplingIncompatibilityMessage(sampling: Meaning['sampling'], gridKind: 'points' | 'bins'): string {
    if (sampling === 'point' && gridKind === 'bins') {
        return 'Sampling rule "point" requires a point grid (x coordinates); bin boundaries are not compatible.';
    }
    if ((sampling === 'bin-integral' || sampling === 'bin-density') && gridKind === 'points') {
        return `Sampling rule "${sampling}" requires bin boundaries (low/high grid); point data is not compatible.`;
    }
    return `Sampling rule "${sampling}" is not compatible with the ${gridKind} grid.`;
}

function numericFailureMessage(failure: NumericFailure, uncertainty: boolean, line: number, column: number): string {
    const prefix = `Line ${line}, column ${column}: `;
    switch (failure) {
        case 'blank':
            return uncertainty
                ? `${prefix}uncertainty is missing for this row; provide a nonnegative absolute standard uncertainty in y units for every row, or leave the uncertainty column unmapped.`
                : `${prefix}the selected value is blank; enter a number for every row.`;
        case 'format':
            return uncertainty
                ? `${prefix}uncertainty must be one nonnegative absolute standard uncertainty in y units written as a plain decimal or scientific number; relative, percent, interval, formula, special-value and unit-suffixed values require correction outside the tool.`
                : `${prefix}enter a plain decimal or scientific number without units, formulas, locale separators, underscores or special values such as NaN or Infinity.`;
        case 'overflow':
            return uncertainty
                ? `${prefix}the uncertainty is outside the finite binary64 range; correct the source value.`
                : `${prefix}the number is outside the finite binary64 range.`;
        case 'underflow':
            return `${prefix}the nonzero value is too small and would become zero in binary64; correct or rescale the source value.`;
        case 'negative-uncertainty':
            return `${prefix}absolute standard uncertainty cannot be negative; supply nonnegative values in y units for every row.`;
        case 'unsafe-integer':
            return uncertainty
                ? `${prefix}the uncertainty is an integer outside the exact JavaScript safe integer range (|value| > 9007199254740991); exact counts or magnitudes this large are not supported in this version.`
                : `${prefix}the value is an integer outside the exact JavaScript safe integer range (|value| > 9007199254740991); exact counts or magnitudes this large are not supported in this version, so convert or rescale outside the tool.`;
    }
}

function codePointCount(value: string): number {
    return Array.from(value).length;
}

function validateParsedCsvForMapping(parsed: ParsedCsv, role: Role, collector: IssueCollector): boolean {
    if (!parsed || typeof parsed !== 'object') {
        collector.push({
            code: 'csv-structure-invalid',
            role,
            message: 'The parsed CSV has no headers or data records to map.'
        });
        return false;
    }
    const record = parsed as unknown as Record<string, unknown>;
    const headersRaw = record['headers'];
    const recordsRaw = record['records'];
    if (!Array.isArray(headersRaw) || !Array.isArray(recordsRaw)) {
        collector.push({
            code: 'csv-structure-invalid',
            role,
            message: 'The parsed CSV has no headers or data records to map.'
        });
        return false;
    }
    const headers = headersRaw as readonly unknown[];
    const records = recordsRaw as readonly unknown[];
    const firstRecord =
        records.length > 0 && records[0] && typeof records[0] === 'object' ? (records[0] as Record<string, unknown>) : undefined;
    const firstLine = firstRecord?.['line'];
    const headerRow = typeof firstLine === 'number' && Number.isInteger(firstLine) && firstLine > 1 ? firstLine - 1 : 1;
    if (headers.length === 0) {
        collector.push({
            code: 'csv-missing-header',
            role,
            message: 'A CSV header row is required.'
        });
        return false;
    }
    if (headers.length > REFERENCE_CSV_LIMITS.maxHeaders) {
        collector.push({
            code: 'csv-too-many-headers',
            role,
            message: `The CSV header has more than ${REFERENCE_CSV_LIMITS.maxHeaders} columns.`
        });
        return false;
    }
    const seenHeaders = new Set<string>();
    for (let index = 0; index < headers.length; index++) {
        const raw = headers[index];
        if (typeof raw !== 'string') {
            collector.push({
                code: 'csv-header-invalid',
                role,
                row: headerRow,
                column: index + 1,
                message: `Header column ${index + 1} must be text.`
            });
            continue;
        }
        const normalized = normalizeReferenceText(raw);
        if (normalized.length === 0) {
            collector.push({
                code: 'csv-header-empty',
                role,
                row: headerRow,
                column: index + 1,
                message: `Header column ${index + 1} is empty after trimming.`
            });
            continue;
        }
        if (normalized !== raw) {
            collector.push({
                code: 'csv-header-invalid',
                role,
                row: headerRow,
                column: index + 1,
                message: `Header column ${index + 1} must already be trimmed and Unicode NFC-normalized.`
            });
        }
        if (codePointCount(normalized) > REFERENCE_CSV_LIMITS.maxHeaderLength) {
            collector.push({
                code: 'csv-header-too-long',
                role,
                row: headerRow,
                column: index + 1,
                message: `Header column ${index + 1} exceeds the ${REFERENCE_CSV_LIMITS.maxHeaderLength}-character limit.`
            });
        }
        if (seenHeaders.has(normalized)) {
            collector.push({
                code: 'csv-header-duplicate',
                role,
                row: headerRow,
                column: index + 1,
                message: `Header column ${index + 1} duplicates an earlier column heading.`
            });
        } else {
            seenHeaders.add(normalized);
        }
    }
    if (collector.hasIssues) {
        return false;
    }
    if (records.length === 0) {
        collector.push({
            code: 'csv-no-records',
            role,
            message: 'The CSV has a header but no data records.'
        });
        return false;
    }
    if (records.length > REFERENCE_CSV_LIMITS.maxRecords) {
        collector.push({
            code: 'csv-too-many-records',
            role,
            message: `The CSV contains more than ${REFERENCE_CSV_LIMITS.maxRecords} data records; shorten or split the file.`
        });
        return false;
    }
    for (let recordIndex = 0; recordIndex < records.length; recordIndex++) {
        const rawRecord = records[recordIndex];
        if (!rawRecord || typeof rawRecord !== 'object') {
            collector.push({
                code: 'csv-structure-invalid',
                role,
                message: `Data record ${recordIndex + 1} is malformed.`
            });
            continue;
        }
        const rec = rawRecord as Record<string, unknown>;
        const rawLine = rec['line'];
        const lineValid = typeof rawLine === 'number' && Number.isInteger(rawLine) && rawLine >= 1;
        const line = lineValid ? (rawLine as number) : undefined;
        if (!lineValid) {
            collector.push({
                code: 'csv-line-invalid',
                role,
                message: `Data record ${recordIndex + 1} must have a positive integer one-based line number.`
            });
        }
        const rawCells = rec['cells'];
        if (!Array.isArray(rawCells)) {
            collector.push({
                code: 'csv-structure-invalid',
                role,
                ...(line !== undefined ? { row: line } : {}),
                message: `Data record ${recordIndex + 1} must contain a cell array.`
            });
            continue;
        }
        const cells = rawCells as readonly unknown[];
        if (cells.length !== headers.length) {
            collector.push({
                code: 'csv-field-count',
                role,
                ...(line !== undefined ? { row: line } : {}),
                message: `Data record ${recordIndex + 1}${
                    line !== undefined ? ` on line ${line}` : ''
                } has ${cells.length} field${cells.length === 1 ? '' : 's'}; expected ${headers.length}.`
            });
        }
        const scanCount = Math.min(cells.length, headers.length);
        for (let cellIndex = 0; cellIndex < scanCount; cellIndex++) {
            const cell = cells[cellIndex];
            if (typeof cell !== 'string') {
                collector.push({
                    code: 'csv-structure-invalid',
                    role,
                    ...(line !== undefined ? { row: line } : {}),
                    column: cellIndex + 1,
                    message: `Data record ${recordIndex + 1}${
                        line !== undefined ? ` on line ${line}` : ''
                    }, column ${cellIndex + 1} must be text.`
                });
                continue;
            }
            if (codePointCount(cell) > REFERENCE_CSV_LIMITS.maxFieldLength) {
                collector.push({
                    code: 'csv-field-too-long',
                    role,
                    ...(line !== undefined ? { row: line } : {}),
                    column: cellIndex + 1,
                    message: `Data record ${recordIndex + 1}${
                        line !== undefined ? ` on line ${line}` : ''
                    }, column ${cellIndex + 1}: a field exceeds the ${REFERENCE_CSV_LIMITS.maxFieldLength}-character limit.`
                });
            }
        }
    }
    return !collector.hasIssues;
}

/**
 * Map explicitly selected CSV columns into a validated series. Grid coordinates
 * are exact binary64 values; no sorting, rebinning, interpolation or unit
 * conversion is applied.
 */
export function mapReferenceSeries(parsed: ParsedCsv, mapping: Mapping, source: Source, meaning: Meaning, role: Role): Outcome<Series> {
    const collector = new IssueCollector();
    if (role !== 'reference' && role !== 'calculation') {
        collector.push({
            code: 'mapping-role-invalid',
            message: 'The series role must be "reference" or "calculation".'
        });
        return collector.fail();
    }
    if (!validateParsedCsvForMapping(parsed, role, collector)) {
        return collector.fail();
    }

    const sourceOutcome = validateReferenceSource(source, role);
    const meaningOutcome = validateReferenceMeaning(meaning, role);
    if (!sourceOutcome.ok) {
        addBoundedIssues(collector, sourceOutcome.issues, sourceOutcome.omitted);
    }
    if (!meaningOutcome.ok) {
        addBoundedIssues(collector, meaningOutcome.issues, meaningOutcome.omitted);
    }
    if (!sourceOutcome.ok || !meaningOutcome.ok) {
        return collector.fail();
    }
    const canonicalSource = sourceOutcome.value;
    const canonicalMeaning = meaningOutcome.value;

    if (!mapping || typeof mapping !== 'object') {
        collector.push({
            code: 'mapping-kind-invalid',
            role,
            message: 'Choose a point mapping (x and y) or a bin mapping (low, high and y).'
        });
        return collector.fail();
    }
    const mappingRecord = mapping as unknown as Record<string, unknown>;
    const mappingKind = mappingRecord['kind'];
    if (mappingKind !== 'points' && mappingKind !== 'bins') {
        collector.push({
            code: 'mapping-kind-invalid',
            role,
            message: 'Choose a point mapping (x and y) or a bin mapping (low, high and y).'
        });
        return collector.fail();
    }
    if (!isSamplingCompatibleWithGrid(canonicalMeaning.sampling, mappingKind)) {
        collector.push({
            code: 'grid-sampling-incompatible',
            role,
            message: gridSamplingIncompatibilityMessage(canonicalMeaning.sampling, mappingKind)
        });
    }

    const fieldKeys = mappingKind === 'points' ? (['x', 'y', 'u'] as const) : (['low', 'high', 'y', 'u'] as const);
    const hasUncertainty = mappingRecord['u'] !== undefined;
    const validEntries: Array<{ readonly key: string; readonly index: number }> = [];
    for (const key of fieldKeys) {
        if (key === 'u' && !hasUncertainty) {
            continue;
        }
        const rawIndex = mappingRecord[key];
        if (typeof rawIndex !== 'number' || !Number.isInteger(rawIndex) || rawIndex < 0 || rawIndex >= parsed.headers.length) {
            collector.push({
                code: 'mapping-index-invalid',
                role,
                message: `Choose an integer column index in range for the ${key} mapping (0 to ${parsed.headers.length - 1}).`
            });
            continue;
        }
        validEntries.push({ key, index: rawIndex });
    }
    const seen = new Map<number, string>();
    for (const entry of validEntries) {
        const previous = seen.get(entry.index);
        if (previous !== undefined) {
            collector.push({
                code: 'mapping-duplicate-column',
                role,
                message: `The same column is selected for both ${previous} and ${entry.key}; each mapped role must use a distinct column.`
            });
        } else {
            seen.set(entry.index, entry.key);
        }
    }
    if (hasUncertainty && canonicalMeaning.uncertaintyMeaning !== 'absolute-standard') {
        collector.push({
            code: 'uncertainty-meaning-required',
            role,
            message:
                'Require an explicit declaration of meaning for supplied uncertainty values: set uncertaintyMeaning to "absolute-standard" (absolute standard uncertainty in y units); relative, percent, interval or prose descriptions are not supported.'
        });
    }
    if (collector.hasIssues) {
        return collector.fail();
    }

    const indexByKey = new Map<string, number>();
    for (const entry of validEntries) {
        indexByKey.set(entry.key, entry.index);
    }
    const selectionKeys = fieldKeys.filter((key) => key !== 'u' || hasUncertainty);
    const xValues: number[] = [];
    const lowValues: number[] = [];
    const highValues: number[] = [];
    const values: number[] = [];
    const uncertaintyValues: number[] | undefined = hasUncertainty ? [] : undefined;

    for (const record of parsed.records) {
        const rowValues: Record<string, number> = {};
        const failures: Array<{ readonly key: string; readonly columnIndex: number; readonly failure: NumericFailure }> = [];
        for (const key of selectionKeys) {
            const columnIndex = indexByKey.get(key);
            if (columnIndex === undefined) {
                continue;
            }
            const rawCell = record.cells[columnIndex];
            const isUncertainty = key === 'u';
            const parsedNumber = parseStrictNumber(typeof rawCell === 'string' ? rawCell : '', isUncertainty);
            if (parsedNumber.ok) {
                rowValues[key] = parsedNumber.value;
            } else {
                if (parsedNumber.value !== undefined) {
                    rowValues[key] = parsedNumber.value;
                }
                failures.push({ key, columnIndex, failure: parsedNumber.failure });
            }
        }
        if (hasUncertainty) {
            const yValue = rowValues['y'];
            const uValue = rowValues['u'];
            const uColumn = indexByKey.get('u');
            if (
                typeof yValue === 'number' &&
                typeof uValue === 'number' &&
                Number.isFinite(yValue) &&
                Number.isFinite(uValue) &&
                (!Number.isFinite(yValue + uValue) || !Number.isFinite(yValue - uValue))
            ) {
                const column = (uColumn ?? 0) + 1;
                collector.push({
                    code: 'uncertainty-endpoint-nonfinite',
                    role,
                    row: record.line,
                    column,
                    message: `Line ${record.line}, column ${column}: value plus or minus uncertainty exceeds the finite binary64 range; correct or rescale the values or uncertainty.`
                });
            }
        }
        for (const failure of failures) {
            collector.push({
                code: numericFailureCode(failure.failure),
                role,
                row: record.line,
                column: failure.columnIndex + 1,
                message: numericFailureMessage(failure.failure, failure.key === 'u', record.line, failure.columnIndex + 1)
            });
        }
        if (mappingKind === 'points') {
            xValues.push(rowValues['x'] ?? 0);
        } else {
            lowValues.push(rowValues['low'] ?? 0);
            highValues.push(rowValues['high'] ?? 0);
        }
        values.push(rowValues['y'] ?? 0);
        if (uncertaintyValues) {
            uncertaintyValues.push(rowValues['u'] ?? 0);
        }
    }
    if (collector.hasIssues) {
        return collector.fail();
    }

    if (mappingKind === 'points') {
        for (let index = 1; index < xValues.length; index++) {
            if (!(xValues[index] > xValues[index - 1])) {
                collector.push({
                    code: 'grid-not-increasing',
                    role,
                    row: parsed.records[index].line,
                    column: (indexByKey.get('x') ?? 0) + 1,
                    message: `Rows ${index} and ${index + 1} (line ${parsed.records[index].line}): x coordinates must be strictly increasing; duplicate, collapsed or reversed coordinates are not accepted.`
                });
            }
        }
    } else {
        for (let index = 0; index < lowValues.length; index++) {
            const record = parsed.records[index];
            if (!(highValues[index] > lowValues[index])) {
                collector.push({
                    code: 'grid-bin-width',
                    role,
                    row: record.line,
                    column: (indexByKey.get('low') ?? 0) + 1,
                    message: `Row ${index + 1} (line ${record.line}): the bin upper bound must be greater than its lower bound.`
                });
            }
            if (index > 0) {
                if (!(lowValues[index] > lowValues[index - 1])) {
                    collector.push({
                        code: 'grid-bins-not-ascending',
                        role,
                        row: record.line,
                        column: (indexByKey.get('low') ?? 0) + 1,
                        message: `Row ${index + 1} (line ${record.line}): bins must be in ascending order; overlapping or reversed bins are not accepted.`
                    });
                } else if (lowValues[index] !== highValues[index - 1]) {
                    collector.push({
                        code: 'grid-bins-not-contiguous',
                        role,
                        row: record.line,
                        column: (indexByKey.get('low') ?? 0) + 1,
                        message: `Row ${index + 1} (line ${record.line}): the bin lower bound must exactly equal the previous upper bound; gaps, overlaps and rebinning are not accepted.`
                    });
                }
            }
        }
    }
    if (collector.hasIssues) {
        return collector.fail();
    }

    const grid: Grid =
        mappingKind === 'points'
            ? Object.freeze({ kind: 'points' as const, x: Object.freeze(xValues) })
            : Object.freeze({
                  kind: 'bins' as const,
                  low: Object.freeze(lowValues),
                  high: Object.freeze(highValues)
              });
    const frozenValues = Object.freeze(values);
    const frozenUncertainty = uncertaintyValues ? Object.freeze(uncertaintyValues) : undefined;
    const base = {
        meaning: canonicalMeaning,
        grid,
        values: frozenValues,
        ...(frozenUncertainty ? { absoluteStandardUncertainty: frozenUncertainty } : {})
    };
    if (role === 'reference') {
        const value: ReferenceSeries = Object.freeze({
            ...base,
            role: 'reference',
            source: canonicalSource as ReferenceSource
        });
        return { ok: true, value };
    }
    const value: CalculationSeries = Object.freeze({
        ...base,
        role: 'calculation',
        source: canonicalSource as CalculationSource
    });
    return { ok: true, value };
}
