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

import { describe, expect, it } from 'vitest';
import type { Mapping, Meaning, Outcome, ParsedCsv, Role, Source } from './reference-types';
import { REFERENCE_CSV_LIMITS, mapReferenceSeries, parseReferenceCsv } from './reference-csv';
import {
    SYNTHETIC_BINS_CALCULATION_CSV,
    SYNTHETIC_BINS_CALCULATION_DIGEST,
    SYNTHETIC_BINS_MEANING,
    SYNTHETIC_BINS_REFERENCE_CSV,
    SYNTHETIC_BINS_REFERENCE_DIGEST,
    SYNTHETIC_POINT_CALCULATION_CSV,
    SYNTHETIC_POINT_CALCULATION_DIGEST,
    SYNTHETIC_POINT_MEANING,
    SYNTHETIC_POINT_REFERENCE_CSV,
    SYNTHETIC_POINT_REFERENCE_DIGEST,
    referenceUtf8,
    syntheticCalculationSource,
    syntheticReferenceSource
} from './reference-fixtures.test-support';

function parseOk(text: string, leadingComments = false): ParsedCsv {
    const result = parseReferenceCsv(referenceUtf8(text), { leadingComments });
    expect(result.ok).toBe(true);
    if (!result.ok) {
        throw new Error(result.issues.map((issue) => `${issue.code}: ${issue.message}`).join('\n'));
    }
    return result.value;
}

function expectParseFailure(
    input: string | Uint8Array,
    leadingComments = false,
    expectedCode?: string
): Extract<Outcome<ParsedCsv>, { readonly ok: false }> {
    const bytes = typeof input === 'string' ? referenceUtf8(input) : input;
    const result = parseReferenceCsv(bytes, { leadingComments });
    expect(result.ok).toBe(false);
    if (result.ok) {
        throw new Error('Expected CSV parsing to fail.');
    }
    expect(result.issues.length).toBeLessThanOrEqual(REFERENCE_CSV_LIMITS.maxIssues);
    if (expectedCode) {
        expect(result.issues.map((issue) => issue.code)).toContain(expectedCode);
    }
    return result;
}

function pointMeaning(overrides: Partial<Record<keyof Meaning, unknown>>): Meaning {
    return { ...SYNTHETIC_POINT_MEANING, ...overrides } as unknown as Meaning;
}

function mapPoint(
    text: string,
    options: {
        readonly meaning?: Meaning;
        readonly mapping?: Mapping;
        readonly source?: Source;
        readonly role?: Role;
        readonly leadingComments?: boolean;
    } = {}
) {
    const parsed = parseOk(text, options.leadingComments ?? false);
    const mapping: Mapping = options.mapping ?? { kind: 'points', x: 0, y: 1 };
    return mapReferenceSeries(
        parsed,
        mapping,
        options.source ?? syntheticReferenceSource(),
        options.meaning ?? SYNTHETIC_POINT_MEANING,
        options.role ?? 'reference'
    );
}

function mapBins(
    text: string,
    options: {
        readonly meaning?: Meaning;
        readonly mapping?: Mapping;
        readonly source?: Source;
        readonly role?: Role;
        readonly leadingComments?: boolean;
    } = {}
) {
    const parsed = parseOk(text, options.leadingComments ?? false);
    const mapping: Mapping = options.mapping ?? { kind: 'bins', low: 0, high: 1, y: 2 };
    return mapReferenceSeries(
        parsed,
        mapping,
        options.source ?? syntheticReferenceSource({ digest: SYNTHETIC_BINS_REFERENCE_DIGEST }),
        options.meaning ?? SYNTHETIC_BINS_MEANING,
        options.role ?? 'reference'
    );
}

function expectOutcomeFailure<T>(outcome: Outcome<T>): Extract<Outcome<T>, { readonly ok: false }> {
    expect(outcome.ok).toBe(false);
    if (outcome.ok) {
        throw new Error('Expected failure.');
    }
    return outcome;
}

function exactSizeCsv(targetBytes: number): string {
    const headers = Array.from({ length: 32 }, (_, index) => `c${index}`).join(',');
    const rows = Array.from({ length: 200 }, (_, rowIndex) => [String(rowIndex), '1', ...Array.from({ length: 30 }, () => '')]);
    const render = (): string => [headers, ...rows.map((row) => row.join(','))].join('\n');
    let remaining = targetBytes - referenceUtf8(render()).byteLength;
    for (const row of rows) {
        for (let column = 2; column < 32 && remaining > 0; column++) {
            const add = Math.min(remaining, 256);
            row[column] = 'z'.repeat(add);
            remaining -= add;
        }
        if (remaining === 0) {
            break;
        }
    }
    const text = render();
    expect(referenceUtf8(text).byteLength).toBe(targetBytes);
    return text;
}

describe('parseReferenceCsv', () => {
    it('parses headers and data records with physical line numbers', () => {
        const parsed = parseOk('x,y\n0,1\n2,3\n');
        expect(parsed.headers).toEqual(['x', 'y']);
        expect(parsed.records).toEqual([
            { line: 2, cells: ['0', '1'] },
            { line: 3, cells: ['2', '3'] }
        ]);
        expect(parsed.commentCount).toBe(0);
        expect(REFERENCE_CSV_LIMITS.maxBytes).toBe(1_048_576);
    });

    it('accepts an optional final newline and preserves no trailing empty record', () => {
        expect(parseOk('x,y\n0,1').records).toEqual([{ line: 2, cells: ['0', '1'] }]);
        expect(parseOk('x,y\n0,1\r\n').records).toEqual([{ line: 2, cells: ['0', '1'] }]);
    });

    it('strips an optional UTF-8 BOM and accepts CRLF', () => {
        const parsed = parseOk('\ufeffx,y\r\n0,1e-5\r\n1,-.3\r\n');
        expect(parsed.headers).toEqual(['x', 'y']);
        expect(parsed.records).toEqual([
            { line: 2, cells: ['0', '1e-5'] },
            { line: 3, cells: ['1', '-.3'] }
        ]);
    });

    it('parses quoted commas, escaped quotes and quoted empty fields', () => {
        const parsed = parseOk('"x","sample, ""test"""\r\n"0","2"\r\n"1",""');
        expect(parsed.headers).toEqual(['x', 'sample, "test"']);
        expect(parsed.records).toEqual([
            { line: 2, cells: ['0', '2'] },
            { line: 3, cells: ['1', ''] }
        ]);
    });

    it('trims and NFC-normalizes headers while retaining uniqueness checks', () => {
        const parsed = parseOk(' x , y \n1,2');
        expect(parsed.headers).toEqual(['x', 'y']);
    });

    it('accepts leading comment lines only when explicitly enabled and counts physical lines', () => {
        const parsed = parseOk('# dataset\n# units\ntime,V\n0,1\n', true);
        expect(parsed.commentCount).toBe(2);
        expect(parsed.headers).toEqual(['time', 'V']);
        expect(parsed.records).toEqual([{ line: 4, cells: ['0', '1'] }]);

        const disabled = expectParseFailure('# dataset\nx,y\n1,2', false, 'csv-comment-disabled');
        expect(disabled.issues[0].message.toLowerCase()).toContain('comment');

        const misplaced = expectParseFailure('x,y\n1,2\n# more\n2,3', true, 'csv-comment-misplaced');
        expect(misplaced.issues[0].row).toBe(3);
    });

    it('enforces the leading comment line limit', () => {
        const accepted = parseOk('# note\n'.repeat(32) + 'x,y\n1,2', true);
        expect(accepted.commentCount).toBe(32);
        expectParseFailure('# note\n'.repeat(33) + 'x,y\n1,2', true, 'csv-too-many-comments');
    });

    it('rejects invalid UTF-8, NUL, bare CR and blank interior rows', () => {
        expectParseFailure(new Uint8Array([120, 44, 121, 10, 48, 44, 255]), false, 'csv-invalid-utf8');
        expectParseFailure('x,y\n1,\0', false, 'csv-nul');
        expectParseFailure('x,y\r1,2', false, 'csv-bare-cr');
        expectParseFailure('x,y\n1,2\n\n3,4', false, 'csv-blank-row');
        expectParseFailure('x,y\n1,2\n   \n3,4', false, 'csv-blank-row');
    });

    it('rejects malformed quoting, embedded newlines and junk after closing quotes', () => {
        expectParseFailure('x,y\n1,"2', false, 'csv-unterminated-quote');
        expectParseFailure('x,y\n1,"2\n3"', false, 'csv-embedded-newline');
        expectParseFailure('x,y\n1,"2"x', false, 'csv-junk-after-quote');
        expectParseFailure('x,y\n1,a"b', false, 'csv-unexpected-quote');
        expectParseFailure('x,y\n1,"2" ', false, 'csv-junk-after-quote');
    });

    it('rejects blank, duplicate-after-NFC, overlong and too many headers', () => {
        expectParseFailure('x, \n1,2', false, 'csv-header-empty');
        expectParseFailure('x, x \n1,2', false, 'csv-header-duplicate');
        expectParseFailure('é,e\u0301\n1,2', false, 'csv-header-duplicate');
        expectParseFailure('x,' + 'y'.repeat(129) + '\n1,2', false, 'csv-header-too-long');
        expectParseFailure(Array.from({ length: 33 }, (_, index) => `c${index}`).join(',') + '\n1', false, 'csv-too-many-headers');
        const thirtyTwo =
            Array.from({ length: 32 }, (_, index) => `c${index}`).join(',') +
            '\n' +
            Array.from({ length: 32 }, (_, index) => String(index)).join(',');
        expect(parseOk(thirtyTwo).headers).toHaveLength(32);
    });

    it('rejects missing or extra fields and overlong fields', () => {
        expectParseFailure('x,y\n1', false, 'csv-field-count');
        expectParseFailure('x,y\n1,2,3', false, 'csv-field-count');
        expectParseFailure('x,y,z\n1,2,' + 'z'.repeat(257), false, 'csv-field-too-long');
        const longest = 'x,y\n1,' + 'z'.repeat(256);
        expect(parseOk(longest).records[0].cells[1]).toHaveLength(256);
    });

    it('rejects missing header, missing records and excess records', () => {
        expectParseFailure('', false, 'csv-missing-header');
        expectParseFailure('# only comment\n', true, 'csv-missing-header');
        expectParseFailure('x,y\n', false, 'csv-no-records');
        const twoHundred = 'x,y\n' + Array.from({ length: 200 }, (_, index) => `${index},1`).join('\n');
        expect(parseOk(twoHundred).records).toHaveLength(200);
        const twoHundredOne = 'x,y\n' + Array.from({ length: 201 }, (_, index) => `${index},1`).join('\n');
        const failure = expectParseFailure(twoHundredOne, false, 'csv-too-many-records');
        expect(failure.issues[0].row).toBe(202);
    });

    it('enforces the byte cap before decoding and accepts the exact boundary', () => {
        const exact = exactSizeCsv(REFERENCE_CSV_LIMITS.maxBytes);
        const parsed = parseOk(exact);
        expect(parsed.records).toHaveLength(200);
        expect(parsed.headers).toHaveLength(32);
        const oversize = exactSizeCsv(REFERENCE_CSV_LIMITS.maxBytes + 1);
        expectParseFailure(oversize, false, 'csv-too-large');
        expectParseFailure(new Uint8Array(REFERENCE_CSV_LIMITS.maxBytes + 1), false, 'csv-too-large');
    });

    it('accepts an aggregate footer structurally and leaves inert fields untouched', () => {
        const parsed = parseOk('x,y\n1,2\ntotal,3');
        expect(parsed.records[1]).toEqual({ line: 3, cells: ['total', '3'] });
        const parsedInert = parseOk('x,y,z\n1,-2,  =label');
        expect(parsedInert.records[0].cells[2]).toBe('  =label');
    });

    it('does not echo raw field values in failure messages', () => {
        const failure = expectParseFailure('x,y\n1,"SECRET_TOKEN_VALUE"x', false, 'csv-junk-after-quote');
        expect(failure.issues[0].message).not.toContain('SECRET_TOKEN_VALUE');
        const headerFailure = expectParseFailure('x,SECRET_HEADER_VALUE,SECRET_HEADER_VALUE\n1,2,3', false, 'csv-header-duplicate');
        expect(headerFailure.issues.map((issue) => issue.message).join(' ')).not.toContain('SECRET_HEADER_VALUE');
    });
});

describe('mapReferenceSeries', () => {
    it('maps the frozen point reference CSV with optional uncertainty', () => {
        const result = mapPoint(SYNTHETIC_POINT_REFERENCE_CSV, {
            mapping: { kind: 'points', x: 0, y: 1, u: 2 }
        });
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        expect(result.value.role).toBe('reference');
        expect(result.value.source.id).toBe('ref-synthetic');
        expect((result.value.source as { readonly digest?: string }).digest).toBe(SYNTHETIC_POINT_REFERENCE_DIGEST);
        expect(result.value.meaning).toEqual(SYNTHETIC_POINT_MEANING);
        expect(result.value.grid).toEqual({ kind: 'points', x: [0, 1, 2, 3] });
        expect(result.value.values).toEqual([2, 0, -4, 1e-6]);
        expect(result.value.absoluteStandardUncertainty).toEqual([0.2, 0.1, 0, 1e-8]);
    });

    it('maps the frozen point calculation CSV', () => {
        const result = mapPoint(SYNTHETIC_POINT_CALCULATION_CSV, {
            source: syntheticCalculationSource('csv', {
                digest: SYNTHETIC_POINT_CALCULATION_DIGEST,
                label: 'Synthetic calculation'
            }),
            role: 'calculation'
        });
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        expect(result.value.role).toBe('calculation');
        expect(result.value.grid).toEqual({ kind: 'points', x: [0, 1, 2, 3] });
        expect(result.value.values).toEqual([3, 1, -3, 8e-7]);
        expect(result.value.absoluteStandardUncertainty).toBeUndefined();
    });

    it('maps the frozen bin reference and calculation CSVs', () => {
        const reference = mapBins(SYNTHETIC_BINS_REFERENCE_CSV, {
            mapping: { kind: 'bins', low: 0, high: 1, y: 2, u: 3 }
        });
        expect(reference.ok).toBe(true);
        if (reference.ok) {
            expect(reference.value.grid).toEqual({ kind: 'bins', low: [1, 2, 4], high: [2, 4, 8] });
            expect(reference.value.values).toEqual([10, 5, 0]);
            expect(reference.value.absoluteStandardUncertainty).toEqual([0.4, 0.1, 0]);
        }
        const calculation = mapBins(SYNTHETIC_BINS_CALCULATION_CSV, {
            source: syntheticCalculationSource('csv', {
                digest: SYNTHETIC_BINS_CALCULATION_DIGEST,
                label: 'Synthetic bin calculation'
            }),
            role: 'calculation'
        });
        expect(calculation.ok).toBe(true);
        if (calculation.ok) {
            expect(calculation.value.grid).toEqual({ kind: 'bins', low: [1, 2, 4], high: [2, 4, 8] });
            expect(calculation.value.values).toEqual([9, 6, 0]);
        }
    });

    it('accepts strict decimal and scientific forms, trims selected tokens and normalizes signed zero', () => {
        const result = mapPoint('x,y\n -0 , -2.5e-3 \n .5 , -4E+1 \n 1 , +.5 \n 2 , 3. \n');
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        expect(result.value.grid).toEqual({ kind: 'points', x: [0, 0.5, 1, 2] });
        expect(Object.is(result.value.grid.kind === 'points' ? result.value.grid.x[0] : NaN, 0)).toBe(true);
        expect(result.value.values).toEqual([-0.0025, -40, 0.5, 3]);
    });

    it('accepts a single row for points and bins', () => {
        const point = mapPoint('x,y\n1,2');
        expect(point.ok).toBe(true);
        if (point.ok) {
            expect(point.value.grid).toEqual({ kind: 'points', x: [1] });
            expect(point.value.values).toEqual([2]);
        }
        const bins = mapBins('lo,hi,y\n1,2,3');
        expect(bins.ok).toBe(true);
        if (bins.ok) {
            expect(bins.value.grid).toEqual({ kind: 'bins', low: [1], high: [2] });
            expect(bins.value.values).toEqual([3]);
        }
    });

    it('keeps unselected columns inert, including formula-like strings', () => {
        const result = mapPoint('x,y,z,w\n1,-2, =label, =1+1\n2,3,NaN,1_000\n');
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.value.values).toEqual([-2, 3]);
        }
        const withHiddenU = mapPoint('x,y,u\n1,2, =not-used\n2,3,5%');
        expect(withHiddenU.ok).toBe(true);
    });

    it('rejects invalid selected numeric tokens with stable codes, physical row and column', () => {
        const cases: ReadonlyArray<readonly [string, string]> = [
            ['', 'value-blank'],
            ['   ', 'value-blank'],
            ['NaN', 'value-format'],
            ['Infinity', 'value-format'],
            ['-Infinity', 'value-format'],
            ['1e400', 'value-overflow'],
            ['-1e400', 'value-overflow'],
            ['1e4000', 'value-overflow'],
            ['1e-400', 'value-underflow'],
            ['2 V', 'value-format'],
            ['=1+1', 'value-format'],
            ['0x10', 'value-format'],
            ['9007199254740993', 'value-unsafe-integer'],
            ['1e16', 'value-unsafe-integer'],
            ['1_000', 'value-format'],
            ['"1,2"', 'value-format'],
            ['"1,23"', 'value-format'],
            ['1.2.3', 'value-format'],
            ['1e', 'value-format']
        ];
        for (const [token, code] of cases) {
            const outcome = mapPoint(`x,y\n0,${token}\n`);
            const failure = expectOutcomeFailure(outcome);
            expect(failure.issues.length).toBeGreaterThan(0);
            const issue = failure.issues[0];
            expect(issue.code).toBe(code);
            expect(issue.role).toBe('reference');
            expect(issue.row).toBe(2);
            expect(issue.column).toBe(2);
        }
    });

    it('explains the unsafe integer limitation without echoing raw values', () => {
        const failure = expectOutcomeFailure(mapPoint('x,y\n0,1e16\n'));
        expect(failure.issues[0].code).toBe('value-unsafe-integer');
        expect(failure.issues[0].message.toLowerCase()).toContain('safe integer');
        const secret = expectOutcomeFailure(mapPoint('x,y\n0,"=DO_NOT_ECHO_SECRET"\n'));
        expect(secret.issues[0].code).toBe('value-format');
        expect(secret.issues[0].message).not.toContain('DO_NOT_ECHO_SECRET');
    });

    it('bounds reported numeric issues and counts omitted findings', () => {
        const rows = Array.from({ length: 15 }, (_, index) => `${index},=bad`).join('\n');
        const failure = expectOutcomeFailure(mapPoint(`x,y\n${rows}\n`));
        expect(failure.issues).toHaveLength(REFERENCE_CSV_LIMITS.maxIssues);
        expect(failure.omitted).toBe(5);
        expect(failure.issues[0].row).toBe(2);
        expect(failure.issues[1].row).toBe(3);
    });

    it('uses physical file line numbers after comments for mapping errors', () => {
        const failure = expectOutcomeFailure(mapPoint('# note\nx,y\n0,1\n1,bad\n', { leadingComments: true }));
        expect(failure.issues[0].row).toBe(4);
        expect(failure.issues[0].column).toBe(2);
    });

    it('maps aggregate footers as CSV but rejects the total row at mapping', () => {
        const failure = expectOutcomeFailure(mapPoint('x,y\n1,2\ntotal,3\n'));
        expect(failure.issues[0].code).toBe('value-format');
        expect(failure.issues[0].row).toBe(3);
        expect(failure.issues[0].column).toBe(1);
    });

    it('validates mapping indices, range and distinct columns', () => {
        const table = 'a,b,c,d\n1,2,3,4\n';
        const badMappings: ReadonlyArray<readonly [unknown, string]> = [
            [{ kind: 'points', x: -1, y: 1 }, 'mapping-index-invalid'],
            [{ kind: 'points', x: 0, y: 4 }, 'mapping-index-invalid'],
            [{ kind: 'points', x: 0.5, y: 1 }, 'mapping-index-invalid'],
            [{ kind: 'points', x: 0, y: NaN }, 'mapping-index-invalid'],
            [{ kind: 'points', x: 0, y: 0 }, 'mapping-duplicate-column'],
            [{ kind: 'points', x: 0, y: 1, u: 0 }, 'mapping-duplicate-column'],
            [{ kind: 'points', x: 0, y: 1, u: 1 }, 'mapping-duplicate-column'],
            [{ kind: 'bins', low: 0, high: 0, y: 2 }, 'mapping-duplicate-column'],
            [{ kind: 'bins', low: 0, high: 1, y: 2, u: 1 }, 'mapping-duplicate-column'],
            [{ kind: 'unknown', x: 0, y: 1 }, 'mapping-kind-invalid']
        ];
        for (const [mapping, code] of badMappings) {
            const failure = expectOutcomeFailure(mapPoint(table, { mapping: mapping as Mapping }));
            expect(failure.issues.map((issue) => issue.code)).toContain(code);
        }
    });

    it('rejects duplicate, collapsed, reversed points and non-contiguous bins', () => {
        const badPoints: ReadonlyArray<readonly [string, string]> = [
            ['x,y\n0.1,1\n0.10000000000000001,2\n', 'grid-not-increasing'],
            ['x,y\n-0,1\n0,2\n', 'grid-not-increasing'],
            ['x,y\n2,1\n1,2\n', 'grid-not-increasing'],
            ['x,y\n1,1\n1,2\n', 'grid-not-increasing']
        ];
        for (const [csv, code] of badPoints) {
            const failure = expectOutcomeFailure(mapPoint(csv));
            expect(failure.issues.map((issue) => issue.code)).toContain(code);
        }
        const badBins: ReadonlyArray<readonly [string, string, number | undefined]> = [
            ['lo,hi,y\n1,1,2\n', 'grid-bin-width', undefined],
            ['lo,hi,y\n2,1,2\n', 'grid-bin-width', undefined],
            ['lo,hi,y\n1,2,1\n3,4,2\n', 'grid-bins-not-contiguous', 3],
            ['lo,hi,y\n1,3,1\n2,4,2\n', 'grid-bins-not-contiguous', 3],
            ['lo,hi,y\n2,3,1\n1,2,2\n', 'grid-bins-not-ascending', 3]
        ];
        for (const [csv, code, row] of badBins) {
            const failure = expectOutcomeFailure(mapBins(csv));
            expect(failure.issues.map((issue) => issue.code)).toContain(code);
            if (row !== undefined) {
                expect(failure.issues[0].row).toBe(row);
            }
        }
    });

    it('accepts contiguous uneven bins with exact shared boundaries', () => {
        const result = mapBins('lo,hi,y\n1,2,10\n2,4,5\n4,8,0\n');
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.value.grid).toEqual({ kind: 'bins', low: [1, 2, 4], high: [2, 4, 8] });
        }
    });

    it('validates optional uncertainty independently and requires its meaning', () => {
        const zero = mapPoint(SYNTHETIC_POINT_REFERENCE_CSV, {
            mapping: { kind: 'points', x: 0, y: 1, u: 2 }
        });
        expect(zero.ok).toBe(true);
        const tables: ReadonlyArray<readonly [string, string, string]> = [
            ['x,y,u\n0,1,-0.1\n', 'value-uncertainty-negative', 'uncertainty'],
            ['x,y,u\n0,1,0.1\n1,2,\n', 'value-blank', 'uncertainty'],
            ['x,y,u\n0,1,5%\n', 'value-format', 'uncertainty'],
            ['x,y,u\n0,1,0.1 (10%)\n', 'value-format', 'uncertainty'],
            ['x,y,u\n0,1,"[0.1,0.2]"\n', 'value-format', 'uncertainty'],
            ['x,y,u\n0,1,0.1±0.02\n', 'value-format', 'uncertainty'],
            ['x,y,u\n0,1,NaN\n', 'value-format', 'uncertainty'],
            ['x,y,u\n0,1,1e400\n', 'value-overflow', 'uncertainty']
        ];
        for (const [csv, code, contains] of tables) {
            const failure = expectOutcomeFailure(mapPoint(csv, { mapping: { kind: 'points', x: 0, y: 1, u: 2 } }));
            expect(failure.issues[0].code).toBe(code);
            expect(failure.issues[0].column).toBe(3);
            expect(failure.issues[0].message.toLowerCase()).toContain(contains);
        }
        for (const missing of [undefined, '', '   ']) {
            const failure = expectOutcomeFailure(
                mapPoint('x,y,u\n0,1,0.5\n', {
                    mapping: { kind: 'points', x: 0, y: 1, u: 2 },
                    meaning: pointMeaning({ uncertaintyMeaning: missing })
                })
            );
            expect(failure.issues[0].code).toBe('uncertainty-meaning-required');
            expect(failure.issues[0].role).toBe('reference');
            expect(failure.issues[0].message).toContain('Require an explicit declaration of meaning');
            expect(failure.issues[0].message).toContain('absolute-standard');
        }
        for (const unsupported of [
            'unknown',
            'N/A',
            'relative percent',
            'percent',
            'relative',
            'interval',
            'Absolute standard uncertainty in V'
        ]) {
            const failure = expectOutcomeFailure(
                mapPoint('x,y,u\n0,1,0.5\n', {
                    mapping: { kind: 'points', x: 0, y: 1, u: 2 },
                    meaning: pointMeaning({ uncertaintyMeaning: unsupported })
                })
            );
            expect(failure.issues[0].code).toBe('meaning-uncertainty-meaning-invalid');
            expect(failure.issues[0].role).toBe('reference');
            expect(failure.issues[0].message).toContain('Only absolute standard uncertainty in y units is supported');
        }
        const explicit = mapPoint('x,y,u\n0,1,0.5\n', {
            mapping: { kind: 'points', x: 0, y: 1, u: 2 },
            meaning: pointMeaning({ uncertaintyMeaning: '  absolute-standard  ' })
        });
        expect(explicit.ok).toBe(true);
        if (explicit.ok) {
            expect(explicit.value.meaning.uncertaintyMeaning).toBe('absolute-standard');
            expect(explicit.value.absoluteStandardUncertainty).toEqual([0.5]);
        }
    });

    it('rejects unsupported uncertainty types even without uncertainty values', () => {
        const failure = expectOutcomeFailure(
            mapPoint('x,y\n0,1\n', {
                meaning: pointMeaning({ uncertaintyMeaning: 'relative percent' })
            })
        );
        expect(failure.issues[0].code).toBe('meaning-uncertainty-meaning-invalid');
        expect(failure.issues[0].role).toBe('reference');
        expect(failure.issues[0].message).toContain('Only absolute standard uncertainty in y units is supported');
    });

    it('enforces sampling and grid compatibility and allows cell-average on either grid', () => {
        for (const sampling of ['bin-integral', 'bin-density'] as const) {
            const failure = expectOutcomeFailure(
                mapPoint('x,y\n0,1\n', {
                    meaning: pointMeaning({ sampling })
                })
            );
            expect(failure.issues.map((issue) => issue.code)).toContain('grid-sampling-incompatible');
            expect(failure.issues[0].role).toBe('reference');
            expect(failure.issues[0].message).toContain(sampling);
            expect(failure.issues[0].message.toLowerCase()).toContain('bin boundaries');
            expect(failure.issues[0].message.toLowerCase()).toContain('point data');
        }
        const pointOnBins = expectOutcomeFailure(
            mapBins('lo,hi,y\n1,2,3\n', {
                meaning: SYNTHETIC_POINT_MEANING
            })
        );
        expect(pointOnBins.issues.map((issue) => issue.code)).toContain('grid-sampling-incompatible');
        expect(pointOnBins.issues[0].message).toContain('Sampling rule "point" requires a point grid');
        expect(pointOnBins.issues[0].message.toLowerCase()).toContain('bin boundaries are not compatible');

        const cellAveragePoints = mapPoint('x,y\n0,1\n', {
            meaning: pointMeaning({ sampling: 'cell-average' })
        });
        expect(cellAveragePoints.ok).toBe(true);
        if (cellAveragePoints.ok) {
            expect(cellAveragePoints.value.grid).toEqual({ kind: 'points', x: [0] });
        }
        const cellAverageBins = mapBins('lo,hi,y\n1,2,3\n', {
            meaning: pointMeaning({ sampling: 'cell-average' })
        });
        expect(cellAverageBins.ok).toBe(true);
        if (cellAverageBins.ok) {
            expect(cellAverageBins.value.grid).toEqual({ kind: 'bins', low: [1], high: [2] });
        }
    });

    it('rejects nonfinite uncertainty endpoints during mapping', () => {
        const failure = expectOutcomeFailure(
            mapPoint('x,y,u\n0,1e308,1e308\n', {
                mapping: { kind: 'points', x: 0, y: 1, u: 2 }
            })
        );
        expect(failure.issues[0].code).toBe('uncertainty-endpoint-nonfinite');
        expect(failure.issues[0].role).toBe('reference');
        expect(failure.issues[0].row).toBe(2);
        expect(failure.issues[0].column).toBe(3);
        expect(failure.issues[0].message.toLowerCase()).toContain('binary64');
        expect(failure.issues.map((issue) => issue.code)).toContain('value-unsafe-integer');
    });

    it('rejects independently constructed parsed CSV shape and bounds violations', () => {
        const rawParsed = (headers: unknown, records: unknown): ParsedCsv =>
            ({ headers, records, commentCount: 0 }) as unknown as ParsedCsv;
        const valid = rawParsed(['x', 'y'], [{ line: 2, cells: ['0', '1'] }]);
        const mapParsed = (parsed: ParsedCsv) =>
            mapReferenceSeries(parsed, { kind: 'points', x: 0, y: 1 }, syntheticReferenceSource(), SYNTHETIC_POINT_MEANING, 'reference');
        expect(mapParsed(valid).ok).toBe(true);

        const manyRecords = Array.from({ length: 201 }, (_, index) => ({
            line: index + 2,
            cells: ['0', '1']
        }));
        const thirtyThreeHeaders = Array.from({ length: 33 }, (_, index) => `c${index}`);
        const thirtyThreeCells = Array.from({ length: 33 }, (_, index) => String(index));
        const cases: ReadonlyArray<readonly [ParsedCsv, string]> = [
            [rawParsed(['x', 'y'], manyRecords), 'csv-too-many-records'],
            [rawParsed(thirtyThreeHeaders, [{ line: 2, cells: thirtyThreeCells }]), 'csv-too-many-headers'],
            [rawParsed([], []), 'csv-missing-header'],
            [rawParsed(['x', 'x'], [{ line: 2, cells: ['0', '1'] }]), 'csv-header-duplicate'],
            [rawParsed(['x', ' '], [{ line: 2, cells: ['0', '1'] }]), 'csv-header-empty'],
            [rawParsed([' x', 'y'], [{ line: 2, cells: ['0', '1'] }]), 'csv-header-invalid'],
            [rawParsed(['e\u0301', 'y'], [{ line: 2, cells: ['0', '1'] }]), 'csv-header-invalid'],
            [rawParsed(['x', 'y'.repeat(129)], [{ line: 2, cells: ['0', '1'] }]), 'csv-header-too-long'],
            [rawParsed(['x', 'y'], [{ line: 2, cells: ['0'] }]), 'csv-field-count'],
            [rawParsed(['x', 'y'], [{ line: 2, cells: ['0', 'z'.repeat(257)] }]), 'csv-field-too-long'],
            [rawParsed(['x', 'y'], [{ line: 0, cells: ['0', '1'] }]), 'csv-line-invalid'],
            [rawParsed(['x', 'y'], [{ line: 1.5, cells: ['0', '1'] }]), 'csv-line-invalid'],
            [rawParsed(['x', 'y'], [{ line: 2, cells: ['0', 1] }]), 'csv-structure-invalid']
        ];
        for (const [parsed, code] of cases) {
            const failure = expectOutcomeFailure(mapParsed(parsed));
            expect(failure.issues.length).toBeLessThanOrEqual(REFERENCE_CSV_LIMITS.maxIssues);
            expect(failure.issues.map((issue) => issue.code)).toContain(code);
            expect(failure.issues.every((issue) => issue.role === 'reference')).toBe(true);
        }
    });

    it('validates source/role pairing and metadata before mapping', () => {
        const referenceWithPin = expectOutcomeFailure(
            mapPoint('x,y\n0,1\n', {
                source: syntheticCalculationSource('pin') as Source
            })
        );
        expect(referenceWithPin.issues.map((issue) => issue.code)).toContain('source-kind-invalid');
        expect(referenceWithPin.issues[0].role).toBe('reference');

        const referenceSimulation = expectOutcomeFailure(
            mapPoint('x,y\n0,1\n', {
                source: { ...syntheticReferenceSource(), evidence: 'simulation' } as unknown as Source
            })
        );
        expect(referenceSimulation.issues.map((issue) => issue.code)).toContain('source-evidence-invalid');

        const calculationExperiment = expectOutcomeFailure(
            mapPoint('x,y\n0,1\n', {
                source: { ...syntheticCalculationSource(), evidence: 'experiment' } as unknown as Source,
                role: 'calculation'
            })
        );
        expect(calculationExperiment.issues.map((issue) => issue.code)).toContain('source-evidence-invalid');

        const missingMetadata = expectOutcomeFailure(
            mapPoint('x,y\n0,1\n', {
                meaning: { ...SYNTHETIC_POINT_MEANING, quantity: '  ' }
            })
        );
        expect(missingMetadata.issues.map((issue) => issue.code)).toContain('meaning-quantity-required');
    });
});
