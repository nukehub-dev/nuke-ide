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
 * Length-prefixed JSON framing for the Python selection REPL pipe.
 *
 * Every frame is a 4-byte big-endian unsigned length followed by that many
 * UTF-8 bytes of JSON. The decoder validates the declared length against the
 * shared wire limit before waiting for (or allocating) the payload, keeps
 * partial reads buffered, and throws bounded errors (never echoing payload
 * bytes) on oversized, malformed, or non-object frames.
 *
 * @module nuke-python/node
 */

import { PYTHON_TOOL_LIMITS } from '../common/nuke-python-protocol';

/** Maximum JSON payload bytes accepted for one frame (8 MiB). */
export const MAX_FRAME_BYTES = PYTHON_TOOL_LIMITS.maxOutputBytes;

/** True for a non-null non-array JSON object value. */
export function isJsonObject(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    if (!isJsonObject(value)) {
        return false;
    }
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

/** Encode one JSON object as a length-prefixed UTF-8 frame. */
export function encodeFrame(value: unknown): Buffer {
    if (!isPlainObject(value)) {
        throw new Error('Frame must be a JSON object');
    }
    let json: string;
    try {
        const encoded = JSON.stringify(value);
        if (typeof encoded !== 'string') {
            throw new Error('Frame is not serializable');
        }
        json = encoded;
    } catch (error) {
        if (error instanceof Error && error.message === 'Frame is not serializable') {
            throw error;
        }
        throw new Error('Frame is not serializable');
    }
    const payloadLength = Buffer.byteLength(json, 'utf8');
    if (payloadLength > MAX_FRAME_BYTES) {
        throw new Error(`Frame exceeds maximum size of ${MAX_FRAME_BYTES} bytes`);
    }
    const frame = Buffer.allocUnsafe(4 + payloadLength);
    frame.writeUInt32BE(payloadLength, 0);
    frame.write(json, 4, payloadLength, 'utf8');
    return frame;
}

/** Minimal writable stream surface used by {@link FrameWriter}. */
export interface FrameWritable {
    write(chunk: Buffer): unknown;
}

/** Writes length-prefixed JSON frames to a stream. */
export class FrameWriter {
    constructor(private readonly stream: FrameWritable) {}

    /** Encode and write one frame; returns false when the stream applied backpressure. */
    writeFrame(value: unknown): boolean {
        const result = this.stream.write(encodeFrame(value));
        return result !== false;
    }

    /** Alias for {@link writeFrame}. */
    write(value: unknown): boolean {
        return this.writeFrame(value);
    }
}

/**
 * Incremental decoder for length-prefixed JSON object frames.
 *
 * Throws an `Error` with a bounded message when a frame declares a length
 * above the configured limit (checked before payload allocation), contains
 * malformed JSON, or does not decode to a JSON object. The internal buffer is
 * cleared on error; callers should tear down the connection.
 */
export class FrameDecoder {
    private buffer: Buffer = Buffer.alloc(0);
    private readonly maxFrameBytes: number;

    constructor(maxFrameBytes: number = MAX_FRAME_BYTES) {
        if (!Number.isSafeInteger(maxFrameBytes) || maxFrameBytes <= 0) {
            throw new Error('Invalid frame limit');
        }
        this.maxFrameBytes = maxFrameBytes;
    }

    /** Bytes currently buffered across partial header/payload reads. */
    get bufferedBytes(): number {
        return this.buffer.length;
    }

    /** Discard any partial frame currently buffered. */
    reset(): void {
        this.buffer = Buffer.alloc(0);
    }

    /**
     * Feed a chunk of bytes and return every complete frame decoded from it.
     *
     * Unknown JSON fields are preserved; only the outer frame must be a JSON
     * object. Throws on invalid framing; the decoder does not recover.
     */
    push(chunk: Buffer): unknown[] {
        if (!Buffer.isBuffer(chunk)) {
            throw new Error('Frame chunk must be a Buffer');
        }
        if (chunk.length === 0) {
            return [];
        }
        this.buffer = this.buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.buffer, chunk]);
        const frames: unknown[] = [];
        let offset = 0;
        while (this.buffer.length - offset >= 4) {
            const length = this.buffer.readUInt32BE(offset);
            if (length > this.maxFrameBytes) {
                this.reset();
                throw new Error(`Frame length exceeds maximum of ${this.maxFrameBytes} bytes`);
            }
            if (this.buffer.length - offset < 4 + length) {
                break;
            }
            const payload = this.buffer.subarray(offset + 4, offset + 4 + length);
            let parsed: unknown;
            try {
                parsed = JSON.parse(payload.toString('utf8'));
            } catch {
                this.reset();
                throw new Error('Malformed JSON frame');
            }
            if (!isJsonObject(parsed)) {
                this.reset();
                throw new Error('Frame must be a JSON object');
            }
            frames.push(parsed);
            offset += 4 + length;
        }
        if (offset > 0) {
            this.buffer = offset === this.buffer.length ? Buffer.alloc(0) : Buffer.from(this.buffer.subarray(offset));
        }
        return frames;
    }
}
