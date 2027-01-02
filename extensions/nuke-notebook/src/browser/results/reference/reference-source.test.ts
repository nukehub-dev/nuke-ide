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

import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { SYNTHETIC_POINT_REFERENCE_CSV, referenceUtf8 } from './reference-fixtures.test-support';
import { REFERENCE_CSV_LIMITS } from './reference-types';
import { localCsvDisplayLabel, readReferenceCsv, REFERENCE_DIGEST_UNAVAILABLE_MESSAGE } from './reference-source';
import type { LocalFileLike } from './reference-source';

function fileLike(
    name: string,
    bytes: Uint8Array,
    options: { reportedSize?: number; onRead?: () => void } = {}
): LocalFileLike & { readonly arrayBuffer: ReturnType<typeof vi.fn> } {
    const arrayBuffer = vi.fn(async () => {
        options.onRead?.();
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    });
    return {
        name,
        size: options.reportedSize ?? bytes.byteLength,
        arrayBuffer
    };
}

function sha256(bytes: Uint8Array): string {
    return createHash('sha256').update(bytes).digest('hex');
}

describe('readReferenceCsv', () => {
    it('requires confirmed workspace trust before reading any bytes', async () => {
        const bytes = referenceUtf8(SYNTHETIC_POINT_REFERENCE_CSV);
        const onRead = vi.fn();
        const file = fileLike('ref.csv', bytes, { onRead });
        const result = await readReferenceCsv(file, { workspaceTrusted: false });
        expect(result.ok).toBe(false);
        if (!result.ok) {
            expect(result.error.code).toBe('untrusted');
            expect(result.error.message).toMatch(/trust/i);
        }
        expect(file.arrayBuffer).not.toHaveBeenCalled();
        expect(onRead).not.toHaveBeenCalled();
    });

    it('rejects an oversized file before reading and after actual byte length', async () => {
        const big = new Uint8Array(REFERENCE_CSV_LIMITS.maxBytes + 1);
        const before = fileLike('big.csv', big, { reportedSize: REFERENCE_CSV_LIMITS.maxBytes + 1 });
        const first = await readReferenceCsv(before, { workspaceTrusted: true });
        expect(first.ok).toBe(false);
        if (!first.ok) {
            expect(first.error.code).toBe('oversize');
            expect(first.error.message).toContain('1 MiB');
        }
        expect(before.arrayBuffer).not.toHaveBeenCalled();

        const hidden = fileLike('big.csv', big, { reportedSize: 10 });
        const second = await readReferenceCsv(hidden, { workspaceTrusted: true });
        expect(second.ok).toBe(false);
        if (!second.ok) {
            expect(second.error.code).toBe('oversize');
        }
        expect(hidden.arrayBuffer).toHaveBeenCalledTimes(1);
    });

    it('reports read failures without leaking a path or exception text', async () => {
        const file: LocalFileLike = {
            name: '/home/private/secret/ref.csv',
            size: 10,
            arrayBuffer: async () => {
                throw new Error('EACCES /home/private/secret/ref.csv');
            }
        };
        const result = await readReferenceCsv(file, { workspaceTrusted: true });
        expect(result.ok).toBe(false);
        if (!result.ok) {
            expect(result.error.code).toBe('read-failed');
            expect(result.error.message).not.toContain('/home');
            expect(result.error.message).not.toContain('secret');
            expect(result.error.message).not.toContain('EACCES');
        }
    });

    it('reads original bytes once, hashes them with SHA-256 and discards the buffer', async () => {
        const bytes = referenceUtf8(SYNTHETIC_POINT_REFERENCE_CSV);
        const buffer = bytes.buffer.slice(0) as ArrayBuffer;
        const held = new Uint8Array(buffer);
        const arrayBuffer = vi.fn(async () => buffer);
        const file: LocalFileLike = { name: 'point-reference.csv', size: bytes.byteLength, arrayBuffer };
        const result = await readReferenceCsv(file, { workspaceTrusted: true });
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        expect(arrayBuffer).toHaveBeenCalledTimes(1);
        expect(result.value.label).toBe('point-reference.csv');
        expect(result.value.byteLength).toBe(bytes.byteLength);
        expect(result.value.digest).toEqual({
            available: true,
            full: sha256(bytes),
            short: sha256(bytes).slice(0, 12)
        });
        expect(result.value.parsed.headers).toEqual(['x_s', 'reference_V', 'u_V']);
        expect(result.value.parsed.records).toHaveLength(4);
        expect(result.value.parsed.records[0].cells).toEqual(['0', '2', '0.2']);
        expect(result.value).not.toHaveProperty('file');
        expect(result.value).not.toHaveProperty('bytes');
        // Raw bytes are cleared after hashing/parsing.
        expect(Array.from(held).every((value) => value === 0)).toBe(true);
    });

    it('normalizes labels to a bounded basename without paths or controls', async () => {
        expect(localCsvDisplayLabel('/home/user/private/run.csv')).toBe('run.csv');
        expect(localCsvDisplayLabel('C:\\Users\\private\\run.csv')).toBe('run.csv');
        expect(localCsvDisplayLabel('\u202e\u0000hidden.csv')).toBe('hidden.csv');
        expect(localCsvDisplayLabel('..')).toBe('Local CSV file');
        const long = `${'a'.repeat(200)}.csv`;
        expect(Array.from(localCsvDisplayLabel(long)).length).toBe(120);
        const file = fileLike('/etc/secret/measurements.csv', referenceUtf8(SYNTHETIC_POINT_REFERENCE_CSV));
        const result = await readReferenceCsv(file, { workspaceTrusted: true });
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.value.label).toBe('measurements.csv');
            expect(JSON.stringify(result.value)).not.toContain('/etc/secret');
        }
    });

    it('passes the leading-comments option explicitly and discloses the count', async () => {
        const withComments = `# source note one\n# source note two\n${SYNTHETIC_POINT_REFERENCE_CSV}`;
        const bytes = referenceUtf8(withComments);
        const disabled = await readReferenceCsv(fileLike('commented.csv', bytes), {
            workspaceTrusted: true,
            leadingComments: false
        });
        expect(disabled.ok).toBe(false);
        if (!disabled.ok) {
            expect(disabled.error.code).toBe('invalid-csv');
            expect(disabled.error.issues?.[0]?.code).toBe('csv-comment-disabled');
        }
        const enabled = await readReferenceCsv(fileLike('commented.csv', bytes), {
            workspaceTrusted: true,
            leadingComments: true
        });
        expect(enabled.ok).toBe(true);
        if (enabled.ok) {
            expect(enabled.value.leadingComments).toBe(true);
            expect(enabled.value.parsed.commentCount).toBe(2);
            expect(enabled.value.parsed.headers[0]).toBe('x_s');
        }
    });

    it('rejects invalid UTF-8 and malformed CSV with structured bounded issues', async () => {
        const invalid = new Uint8Array([0x78, 0x0a, 0xff, 0xfe]);
        const utf8 = await readReferenceCsv(fileLike('bad.csv', invalid), { workspaceTrusted: true });
        expect(utf8.ok).toBe(false);
        if (!utf8.ok) {
            expect(utf8.error.code).toBe('invalid-csv');
            expect(utf8.error.issues?.some((entry) => entry.code === 'csv-invalid-utf8')).toBe(true);
        }
        const malformed = referenceUtf8('a,a\n1,2\n');
        const duplicate = await readReferenceCsv(fileLike('dup.csv', malformed), { workspaceTrusted: true });
        expect(duplicate.ok).toBe(false);
        if (!duplicate.ok) {
            expect(duplicate.error.code).toBe('invalid-csv');
            expect(duplicate.error.issues?.length ?? 0).toBeGreaterThan(0);
            expect(duplicate.error.issues?.length ?? 0).toBeLessThanOrEqual(REFERENCE_CSV_LIMITS.maxIssues);
        }
    });

    it('exposes an explicit digest-unavailable state without silently omitting provenance', async () => {
        const bytes = referenceUtf8(SYNTHETIC_POINT_REFERENCE_CSV);
        const result = await readReferenceCsv(fileLike('ref.csv', bytes), {
            workspaceTrusted: true,
            subtle: null
        });
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        expect(result.value.digest).toEqual({ available: false });
        expect(result.value.parsed.records).toHaveLength(4);
        expect(result.value.leadingComments).toBe(false);
        expect(REFERENCE_DIGEST_UNAVAILABLE_MESSAGE).toMatch(/SHA-256 is unavailable/);

        const rejecting = await readReferenceCsv(fileLike('ref.csv', bytes), {
            workspaceTrusted: true,
            subtle: { digest: async () => Promise.reject(new Error('denied')) }
        });
        expect(rejecting.ok).toBe(true);
        if (rejecting.ok) {
            expect(rejecting.value.digest).toEqual({ available: false });
        }
        const shortHash = await readReferenceCsv(fileLike('ref.csv', bytes), {
            workspaceTrusted: true,
            subtle: { digest: async () => new Uint8Array(16).buffer }
        });
        expect(shortHash.ok).toBe(true);
        if (shortHash.ok) {
            expect(shortHash.value.digest).toEqual({ available: false });
        }
    });

    it('rejects non-file-like inputs without throwing', async () => {
        const result = await readReferenceCsv(null as unknown as LocalFileLike, { workspaceTrusted: true });
        expect(result.ok).toBe(false);
        if (!result.ok) {
            expect(result.error.code).toBe('invalid-file');
        }
    });
});
