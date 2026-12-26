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
import { encodeFrame, FrameDecoder, FrameWriter, MAX_FRAME_BYTES } from './framed-python-transport';

function header(length: number): Buffer {
    const bytes = Buffer.alloc(4);
    bytes.writeUInt32BE(length, 0);
    return bytes;
}

function rawFrame(payload: string): Buffer {
    const body = Buffer.from(payload, 'utf8');
    return Buffer.concat([header(body.length), body]);
}

describe('framed Python transport', () => {
    it('encodes length-prefixed UTF-8 JSON frames with an 8 MiB limit', () => {
        const frame = encodeFrame({ v: 1, kind: 'ping', value: 42 });
        const payload = Buffer.from(JSON.stringify({ v: 1, kind: 'ping', value: 42 }), 'utf8');
        expect(frame.readUInt32BE(0)).toBe(payload.length);
        expect(frame.subarray(4).toString('utf8')).toBe(payload.toString('utf8'));
        expect(MAX_FRAME_BYTES).toBe(8 * 1024 * 1024);
    });

    it('round-trips objects, preserves unknown fields, and leaves version validation to the caller', () => {
        const decoder = new FrameDecoder();
        const input = { v: 99, kind: 'future', futureField: { nested: [1, 2, 3] }, text: 'héllo 🚀 日本' };
        expect(decoder.push(encodeFrame(input))).toEqual([input]);
        expect(decoder.bufferedBytes).toBe(0);
    });

    it('decodes multibyte UTF-8 split across every byte boundary', () => {
        const decoder = new FrameDecoder();
        const input = { v: 1, kind: 'output', text: 'λ 🧪 café 日本語 🚀' };
        const encoded = encodeFrame(input);
        const decoded: unknown[] = [];
        for (let i = 0; i < encoded.length; i += 1) {
            decoded.push(...decoder.push(encoded.subarray(i, i + 1)));
        }
        expect(decoded).toEqual([input]);
        expect(decoder.bufferedBytes).toBe(0);
    });

    it('buffers partial headers/payloads and reports buffered bytes', () => {
        const decoder = new FrameDecoder();
        const frame = encodeFrame({ v: 1, kind: 'partial', value: 'abcdef' });
        expect(decoder.push(frame.subarray(0, 2))).toEqual([]);
        expect(decoder.bufferedBytes).toBe(2);
        expect(decoder.push(frame.subarray(2, 4))).toEqual([]);
        expect(decoder.bufferedBytes).toBe(4);
        expect(decoder.push(frame.subarray(4, 8))).toEqual([]);
        expect(decoder.push(frame.subarray(8))).toEqual([{ v: 1, kind: 'partial', value: 'abcdef' }]);
        expect(decoder.bufferedBytes).toBe(0);
    });

    it('decodes coalesced frames and keeps trailing partial bytes', () => {
        const decoder = new FrameDecoder();
        const first = encodeFrame({ v: 1, kind: 'first' });
        const second = encodeFrame({ v: 1, kind: 'second', list: [1, 2] });
        const third = encodeFrame({ v: 1, kind: 'third' });
        const combined = Buffer.concat([first, second, third.subarray(0, third.length - 2)]);
        expect(decoder.push(combined)).toEqual([
            { v: 1, kind: 'first' },
            { v: 1, kind: 'second', list: [1, 2] }
        ]);
        expect(decoder.bufferedBytes).toBe(third.length - 2);
        expect(decoder.push(third.subarray(third.length - 2))).toEqual([{ v: 1, kind: 'third' }]);
        expect(decoder.bufferedBytes).toBe(0);
    });

    it('rejects oversized declared lengths before payload allocation', () => {
        const decoder = new FrameDecoder();
        expect(() => decoder.push(header(MAX_FRAME_BYTES + 1))).toThrowError(/exceeds maximum/i);
        expect(decoder.bufferedBytes).toBe(0);

        const small = new FrameDecoder(16);
        expect(() => small.push(header(17))).toThrowError(/16 bytes/);
        const body = Buffer.from('{"v":1}', 'utf8');
        expect(small.push(Buffer.concat([header(body.length), body]))).toEqual([{ v: 1 }]);
    });

    it('rejects malformed JSON with a bounded error that does not echo payload bytes', () => {
        const decoder = new FrameDecoder();
        const secret = 'super-secret-payload-token';
        let caught: Error | undefined;
        try {
            decoder.push(rawFrame(`{"broken": "${secret}`));
        } catch (error) {
            caught = error as Error;
        }
        expect(caught).toBeInstanceOf(Error);
        expect(caught?.message).toBe('Malformed JSON frame');
        expect(caught?.message).not.toContain(secret);
        expect(decoder.bufferedBytes).toBe(0);
    });

    it('rejects non-object JSON frames and non-object encode input', () => {
        for (const payload of ['[]', '"text"', '42', 'null', 'true']) {
            const decoder = new FrameDecoder();
            expect(() => decoder.push(rawFrame(payload))).toThrowError('Frame must be a JSON object');
        }
        expect(() => encodeFrame([])).toThrowError('Frame must be a JSON object');
        expect(() => encodeFrame(null)).toThrowError('Frame must be a JSON object');
        expect(() => encodeFrame('text')).toThrowError('Frame must be a JSON object');
        const circular: Record<string, unknown> = {};
        circular.self = circular;
        expect(() => encodeFrame(circular)).toThrowError('Frame is not serializable');
    });

    it('rejects frames exceeding the maximum payload size at encode time', () => {
        expect(() => encodeFrame({ text: 'x'.repeat(MAX_FRAME_BYTES + 1) })).toThrowError(/exceeds maximum size/i);
    });

    it('resets partial state and ignores empty chunks', () => {
        const decoder = new FrameDecoder();
        const frame = encodeFrame({ v: 1, kind: 'after-reset' });
        expect(decoder.push(frame.subarray(0, 6))).toEqual([]);
        expect(decoder.bufferedBytes).toBe(6);
        decoder.reset();
        expect(decoder.bufferedBytes).toBe(0);
        expect(decoder.push(frame)).toEqual([{ v: 1, kind: 'after-reset' }]);
        expect(decoder.push(Buffer.alloc(0))).toEqual([]);
        expect(decoder.bufferedBytes).toBe(0);
    });

    it('FrameWriter writes encoded frames and reports backpressure', () => {
        const chunks: Buffer[] = [];
        let accepted = true;
        const writer = new FrameWriter({
            write(chunk: Buffer) {
                chunks.push(chunk);
                return accepted;
            }
        });
        expect(writer.writeFrame({ v: 1, id: 'a', kind: 'execute' })).toBe(true);
        accepted = false;
        expect(writer.write({ v: 1, id: 'b', kind: 'shutdown' })).toBe(false);
        expect(chunks).toHaveLength(2);
        const decoder = new FrameDecoder();
        expect(decoder.push(Buffer.concat(chunks))).toEqual([
            { v: 1, id: 'a', kind: 'execute' },
            { v: 1, id: 'b', kind: 'shutdown' }
        ]);
    });
});
