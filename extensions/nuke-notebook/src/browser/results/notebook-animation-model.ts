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
 * Pure validation and playback model for bounded scientific animations.
 *
 * Encoded animated GIF/WebP bytes are preflighted from headers and block
 * metadata before any browser decoder is created. Playback uses monotonic
 * time with explicit frame durations, never autoplays and reports dropped
 * display frames when real-time playback falls behind.
 *
 * @module nuke-notebook/browser/results
 */

export const ANIMATION_LIMITS = {
    maxFrames: 120,
    maxFramePixels: 4 * 1024 * 1024,
    maxEncodedBytes: 8 * 1024 * 1024,
    maxDecodedCacheBytes: 64 * 1024 * 1024,
    maxCumulativeDecodedBytes: 512 * 1024 * 1024,
    maxDisplayFps: 30,
    defaultZeroDelayMs: 100
} as const;

export type AnimationMime = 'image/gif' | 'image/webp';

export interface ValidatedAnimationImage {
    readonly mime: AnimationMime;
    readonly data: string;
    readonly byteLength: number;
    readonly width: number;
    readonly height: number;
    readonly frameCount: number;
    readonly durationsMs: readonly number[];
    readonly cumulativeTimesMs: readonly number[];
    readonly totalDurationMs: number;
    readonly pixelsPerFrame: number;
    readonly decodedBytesCumulative: number;
    readonly loopCount: number;
    readonly warnings: readonly string[];
}

export type AnimationParseResult =
    { readonly ok: true; readonly animation: ValidatedAnimationImage } | { readonly ok: false; readonly reason: string };

function base64Bytes(data: string): Uint8Array | undefined {
    if (typeof data !== 'string' || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) {
        return undefined;
    }
    try {
        const binary = atob(data);
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index += 1) {
            bytes[index] = binary.charCodeAt(index);
        }
        return bytes;
    } catch {
        return undefined;
    }
}

function readU16LE(bytes: Uint8Array, offset: number): number {
    return bytes[offset] | (bytes[offset + 1] << 8);
}

function readU24LE(bytes: Uint8Array, offset: number): number {
    return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
}

function readU32LE(bytes: Uint8Array, offset: number): number {
    return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

function asciiAt(bytes: Uint8Array, offset: number, text: string): boolean {
    if (offset + text.length > bytes.length) {
        return false;
    }
    for (let index = 0; index < text.length; index += 1) {
        if (bytes[offset + index] !== text.charCodeAt(index)) {
            return false;
        }
    }
    return true;
}

interface RawAnimation {
    width: number;
    height: number;
    frameCount: number;
    durationsMs: number[];
    loopCount: number;
    warnings: string[];
}

function parseGif(bytes: Uint8Array): { ok: true; raw: RawAnimation } | { ok: false; reason: string } {
    if (bytes.length < 13 || (!asciiAt(bytes, 0, 'GIF87a') && !asciiAt(bytes, 0, 'GIF89a'))) {
        return { ok: false, reason: 'file is not a valid GIF header' };
    }
    const width = readU16LE(bytes, 6);
    const height = readU16LE(bytes, 8);
    if (width <= 0 || height <= 0) {
        return { ok: false, reason: 'GIF dimensions are zero' };
    }
    const packed = bytes[10];
    let offset = 13;
    if (packed & 0x80) {
        const colorTableSize = 3 * (1 << ((packed & 0x07) + 1));
        offset += colorTableSize;
    }
    if (offset >= bytes.length) {
        return { ok: false, reason: 'GIF color table is truncated' };
    }
    const durationsMs: number[] = [];
    const warnings = new Set<string>();
    let frameCount = 0;
    let pendingDelayCs: number | undefined;
    let loopCount = 0;
    let sawTrailer = false;

    const skipSubBlocks = (): boolean => {
        while (offset < bytes.length) {
            const size = bytes[offset];
            offset += 1;
            if (size === 0) {
                return true;
            }
            if (offset + size > bytes.length) {
                return false;
            }
            offset += size;
        }
        return false;
    };

    while (offset < bytes.length && !sawTrailer) {
        const introducer = bytes[offset];
        offset += 1;
        if (introducer === 0x3b) {
            sawTrailer = true;
            break;
        }
        if (introducer === 0x21) {
            if (offset >= bytes.length) {
                return { ok: false, reason: 'GIF extension is truncated' };
            }
            const label = bytes[offset];
            offset += 1;
            if (label === 0xf9) {
                if (offset + 6 > bytes.length || bytes[offset] !== 4 || bytes[offset + 5] !== 0) {
                    return { ok: false, reason: 'GIF graphic control extension is malformed' };
                }
                pendingDelayCs = readU16LE(bytes, offset + 2);
                offset += 6;
            } else if (label === 0xff) {
                if (offset >= bytes.length) {
                    return { ok: false, reason: 'GIF application extension is truncated' };
                }
                const blockSize = bytes[offset];
                offset += 1;
                if (blockSize !== 11 || offset + 11 > bytes.length) {
                    return { ok: false, reason: 'GIF application extension header is malformed' };
                }
                const isNetscape = asciiAt(bytes, offset, 'NETSCAPE2.0');
                offset += 11;
                if (!isNetscape) {
                    if (!skipSubBlocks()) {
                        return { ok: false, reason: 'GIF application extension data is truncated' };
                    }
                } else {
                    let loopParsed = false;
                    while (offset < bytes.length) {
                        const size = bytes[offset];
                        offset += 1;
                        if (size === 0) {
                            break;
                        }
                        if (offset + size > bytes.length) {
                            return { ok: false, reason: 'GIF loop extension is truncated' };
                        }
                        if (size >= 3 && bytes[offset] === 1) {
                            loopCount = readU16LE(bytes, offset + 1);
                            loopParsed = true;
                        }
                        offset += size;
                    }
                    if (!loopParsed) {
                        warnings.add('GIF loop count is missing or malformed; treated as play once.');
                    }
                }
            } else if (!skipSubBlocks()) {
                return { ok: false, reason: 'GIF extension data is truncated' };
            }
            continue;
        }
        if (introducer !== 0x2c) {
            return { ok: false, reason: 'GIF contains an unexpected block' };
        }
        if (offset + 9 > bytes.length) {
            return { ok: false, reason: 'GIF image descriptor is truncated' };
        }
        const left = readU16LE(bytes, offset);
        const top = readU16LE(bytes, offset + 2);
        const frameWidth = readU16LE(bytes, offset + 4);
        const frameHeight = readU16LE(bytes, offset + 6);
        const framePacked = bytes[offset + 8];
        offset += 9;
        if (frameWidth <= 0 || frameHeight <= 0 || left + frameWidth > width || top + frameHeight > height) {
            return { ok: false, reason: 'GIF frame bounds are outside the logical screen' };
        }
        if (framePacked & 0x80) {
            offset += 3 * (1 << ((framePacked & 0x07) + 1));
        }
        if (offset >= bytes.length) {
            return { ok: false, reason: 'GIF local color table is truncated' };
        }
        offset += 1; // LZW minimum code size
        if (!skipSubBlocks()) {
            return { ok: false, reason: 'GIF image data is truncated' };
        }
        frameCount += 1;
        if (frameCount > ANIMATION_LIMITS.maxFrames) {
            return { ok: false, reason: `GIF exceeds the ${ANIMATION_LIMITS.maxFrames}-frame animation limit` };
        }
        if (pendingDelayCs === undefined || pendingDelayCs === 0) {
            if (pendingDelayCs === 0) {
                warnings.add('Zero GIF frame delay was replaced with the 100 ms default.');
            }
            durationsMs.push(ANIMATION_LIMITS.defaultZeroDelayMs);
        } else {
            durationsMs.push(pendingDelayCs * 10);
        }
        pendingDelayCs = undefined;
    }
    if (!sawTrailer && frameCount === 0) {
        return { ok: false, reason: 'GIF has no frames' };
    }
    if (frameCount === 0) {
        return { ok: false, reason: 'GIF has no image frames' };
    }
    return { ok: true, raw: { width, height, frameCount, durationsMs, loopCount, warnings: [...warnings] } };
}

function parseWebp(bytes: Uint8Array): { ok: true; raw: RawAnimation } | { ok: false; reason: string } {
    if (bytes.length < 20 || !asciiAt(bytes, 0, 'RIFF') || !asciiAt(bytes, 8, 'WEBP')) {
        return { ok: false, reason: 'file is not a valid WebP container' };
    }
    const riffSize = readU32LE(bytes, 4);
    if (riffSize + 8 > bytes.length || riffSize < 12) {
        return { ok: false, reason: 'WebP container size is invalid' };
    }
    const end = Math.min(bytes.length, riffSize + 8);
    let offset = 12;
    let width = 0;
    let height = 0;
    let hasAnimationHeader = false;
    let loopCount = 0;
    let frameCount = 0;
    const durationsMs: number[] = [];
    const warnings: string[] = [];
    let sawImageChunk = false;
    while (offset + 8 <= end) {
        if (
            !asciiAt(bytes, offset, 'VP8X') &&
            !asciiAt(bytes, offset, 'ANIM') &&
            !asciiAt(bytes, offset, 'ANMF') &&
            !asciiAt(bytes, offset, 'VP8 ') &&
            !asciiAt(bytes, offset, 'VP8L') &&
            !asciiAt(bytes, offset, 'ALPH') &&
            !asciiAt(bytes, offset, 'ICCP') &&
            !asciiAt(bytes, offset, 'EXIF') &&
            !asciiAt(bytes, offset, 'XMP ')
        ) {
            return { ok: false, reason: 'WebP contains an unrecognized chunk' };
        }
        const chunkType = String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
        const chunkSize = readU32LE(bytes, offset + 4);
        const dataStart = offset + 8;
        if (dataStart + chunkSize > end) {
            return { ok: false, reason: 'WebP chunk is truncated' };
        }
        if (chunkType === 'VP8X') {
            if (chunkSize < 10) {
                return { ok: false, reason: 'WebP extended header is truncated' };
            }
            width = readU24LE(bytes, dataStart + 4) + 1;
            height = readU24LE(bytes, dataStart + 7) + 1;
            const flags = bytes[dataStart];
            if ((flags & 0x02) === 0) {
                return { ok: false, reason: 'WebP is not animated' };
            }
        } else if (chunkType === 'ANIM') {
            if (chunkSize < 6) {
                return { ok: false, reason: 'WebP animation header is truncated' };
            }
            hasAnimationHeader = true;
            loopCount = readU16LE(bytes, dataStart + 4);
        } else if (chunkType === 'ANMF') {
            if (chunkSize < 16) {
                return { ok: false, reason: 'WebP animation frame is truncated' };
            }
            const frameX = readU24LE(bytes, dataStart) * 2;
            const frameY = readU24LE(bytes, dataStart + 3) * 2;
            const frameWidth = readU24LE(bytes, dataStart + 6) + 1;
            const frameHeight = readU24LE(bytes, dataStart + 9) + 1;
            const duration = readU24LE(bytes, dataStart + 12);
            if (width <= 0 || height <= 0 || frameX + frameWidth > width || frameY + frameHeight > height) {
                return { ok: false, reason: 'WebP animation frame bounds are invalid' };
            }
            frameCount += 1;
            if (frameCount > ANIMATION_LIMITS.maxFrames) {
                return { ok: false, reason: `WebP exceeds the ${ANIMATION_LIMITS.maxFrames}-frame animation limit` };
            }
            if (duration === 0) {
                warnings.push('Zero WebP frame duration was replaced with the 100 ms default.');
                durationsMs.push(ANIMATION_LIMITS.defaultZeroDelayMs);
            } else {
                durationsMs.push(duration);
            }
        } else if (chunkType === 'VP8 ' || chunkType === 'VP8L') {
            sawImageChunk = true;
        }
        offset = dataStart + chunkSize + (chunkSize % 2);
    }
    if (!hasAnimationHeader || frameCount === 0) {
        return {
            ok: false,
            reason: sawImageChunk ? 'static WebP is handled as an image, not as an animation' : 'WebP has no animation frames'
        };
    }
    if (width <= 0 || height <= 0) {
        return { ok: false, reason: 'WebP animation has no extended canvas dimensions' };
    }
    return { ok: true, raw: { width, height, frameCount, durationsMs, loopCount, warnings: [...new Set(warnings)] } };
}

/** Validate an encoded animated image from bytes before any browser decode. */
export function parseAnimatedImage(bytes: Uint8Array, mime: string, base64: string): AnimationParseResult {
    if (mime !== 'image/gif' && mime !== 'image/webp') {
        return { ok: false, reason: 'only GIF and WebP animations are supported' };
    }
    if (bytes.byteLength === 0 || bytes.byteLength > ANIMATION_LIMITS.maxEncodedBytes) {
        return { ok: false, reason: `animation exceeds the ${ANIMATION_LIMITS.maxEncodedBytes}-byte encoded limit` };
    }
    const parsed = mime === 'image/gif' ? parseGif(bytes) : parseWebp(bytes);
    if (!parsed.ok) {
        return parsed;
    }
    const { width, height, frameCount, durationsMs, loopCount, warnings } = parsed.raw;
    const pixelsPerFrame = width * height;
    if (pixelsPerFrame <= 0 || pixelsPerFrame > ANIMATION_LIMITS.maxFramePixels) {
        return {
            ok: false,
            reason: `animation frame ${width}x${height} exceeds the ${ANIMATION_LIMITS.maxFramePixels}-pixel frame limit`
        };
    }
    const decodedBytesCumulative = frameCount * pixelsPerFrame * 4;
    if (decodedBytesCumulative > ANIMATION_LIMITS.maxCumulativeDecodedBytes) {
        return {
            ok: false,
            reason: `animation cumulative decoded work (${frameCount} frames, ${width}x${height}) exceeds the ${ANIMATION_LIMITS.maxCumulativeDecodedBytes}-byte budget`
        };
    }
    if (
        durationsMs.length !== frameCount ||
        durationsMs.some((duration) => !Number.isFinite(duration) || duration <= 0 || duration > 3_600_000)
    ) {
        return { ok: false, reason: 'animation frame durations are invalid' };
    }
    const cumulativeTimesMs: number[] = [];
    let total = 0;
    for (const duration of durationsMs) {
        cumulativeTimesMs.push(total);
        total += duration;
    }
    if (!Number.isFinite(total) || total <= 0) {
        return { ok: false, reason: 'animation total duration is invalid' };
    }
    return {
        ok: true,
        animation: {
            mime,
            data: base64,
            byteLength: bytes.byteLength,
            width,
            height,
            frameCount,
            durationsMs: [...durationsMs],
            cumulativeTimesMs,
            totalDurationMs: total,
            pixelsPerFrame,
            decodedBytesCumulative,
            loopCount,
            warnings
        }
    };
}

/** Parse a base64-encoded animated GIF/WebP item with strict base64 and header bounds. */
export function parseAnimatedImageBase64(data: string, mime: string): AnimationParseResult {
    if (typeof data !== 'string' || data.length === 0) {
        return { ok: false, reason: 'animation data is empty' };
    }
    if (Math.floor((data.length * 3) / 4) > ANIMATION_LIMITS.maxEncodedBytes + 3) {
        return { ok: false, reason: `animation exceeds the ${ANIMATION_LIMITS.maxEncodedBytes}-byte encoded limit` };
    }
    const bytes = base64Bytes(data);
    if (!bytes) {
        return { ok: false, reason: 'animation data is not valid base64' };
    }
    return parseAnimatedImage(bytes, mime, data);
}

export type AnimationPlaybackState = 'poster' | 'loading' | 'paused' | 'playing' | 'ended' | 'failed' | 'disposed';
export type AnimationSpeed = 0.5 | 1 | 2;

export interface AnimationTickResult {
    readonly frameIndex: number;
    readonly droppedFrames: number;
    readonly ended: boolean;
    readonly changed: boolean;
}

/**
 * Deterministic monotonic-clock playback controller. Pure and fake-clock
 * testable; the view owns decoding and rendering.
 */
export class AnimationPlaybackController {
    readonly frameCount: number;
    readonly durationsMs: readonly number[];
    readonly cumulativeTimesMs: readonly number[];
    readonly totalDurationMs: number;
    state: AnimationPlaybackState = 'poster';
    frameIndex = 0;
    speed: AnimationSpeed = 1;
    loop = false;
    droppedFramesTotal = 0;
    private playStartedAt = 0;
    private playStartTimeMs = 0;
    private readonly listeners = new Set<() => void>();

    constructor(timeline: Pick<ValidatedAnimationImage, 'frameCount' | 'durationsMs' | 'cumulativeTimesMs' | 'totalDurationMs'>) {
        if (timeline.frameCount <= 0 || timeline.durationsMs.length !== timeline.frameCount) {
            throw new Error('animation timeline is invalid');
        }
        this.frameCount = timeline.frameCount;
        this.durationsMs = [...timeline.durationsMs];
        this.cumulativeTimesMs = [...timeline.cumulativeTimesMs];
        this.totalDurationMs = timeline.totalDurationMs;
    }

    subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    private notify(): void {
        for (const listener of [...this.listeners]) {
            listener();
        }
    }

    private ensureActive(): boolean {
        return this.state !== 'disposed';
    }

    /** Mark poster loading/ready/failed without changing frame position. */
    setReadyState(state: 'poster' | 'loading' | 'failed'): void {
        if (!this.ensureActive()) {
            return;
        }
        if (this.state === 'playing') {
            return;
        }
        this.state = state;
        this.notify();
    }

    /** Explicit gesture: start from current frame (or frame 0 after ended). */
    play(nowMs: number): void {
        if (!Number.isFinite(nowMs)) {
            return;
        }
        if (!this.ensureActive() || this.state === 'failed' || this.state === 'loading') {
            return;
        }
        if (this.frameCount <= 1) {
            this.state = 'ended';
            this.frameIndex = 0;
            this.notify();
            return;
        }
        if (this.state === 'ended' || this.frameIndex >= this.frameCount - 1) {
            if (!this.loop) {
                this.frameIndex = 0;
            }
        }
        this.state = 'playing';
        this.playStartedAt = nowMs;
        this.playStartTimeMs = this.cumulativeTimesMs[this.frameIndex] ?? 0;
        this.notify();
    }

    pause(): void {
        if (!this.ensureActive() || this.state !== 'playing') {
            return;
        }
        this.state = 'paused';
        this.notify();
    }

    seek(index: number, nowMs?: number): void {
        if (!Number.isFinite(index) || (nowMs !== undefined && !Number.isFinite(nowMs))) {
            return;
        }
        if (!this.ensureActive() || this.state === 'failed' || this.state === 'loading') {
            return;
        }
        const clamped = Math.min(this.frameCount - 1, Math.max(0, Math.trunc(index)));
        this.frameIndex = clamped;
        if (this.state === 'playing') {
            const now = nowMs ?? this.playStartedAt;
            this.playStartedAt = now;
            this.playStartTimeMs = this.cumulativeTimesMs[clamped] ?? 0;
        } else if (this.state === 'ended') {
            this.state = 'paused';
        }
        this.notify();
    }

    step(delta: number, nowMs?: number): void {
        if (!Number.isFinite(delta) || (nowMs !== undefined && !Number.isFinite(nowMs))) {
            return;
        }
        if (!this.ensureActive() || this.state === 'playing') {
            return;
        }
        this.seek(this.frameIndex + delta, nowMs);
    }

    setSpeed(speed: AnimationSpeed): void {
        if (!this.ensureActive() || (speed !== 0.5 && speed !== 1 && speed !== 2)) {
            return;
        }
        this.speed = speed;
        this.notify();
    }

    setLoop(loop: boolean): void {
        if (!this.ensureActive()) {
            return;
        }
        this.loop = loop === true;
        this.notify();
    }

    reset(): void {
        if (!this.ensureActive()) {
            return;
        }
        this.state = this.state === 'loading' || this.state === 'failed' ? this.state : 'poster';
        this.frameIndex = 0;
        this.notify();
    }

    /** Advance playback using monotonic time; returns the target frame and any dropped display frames. */
    tick(nowMs: number): AnimationTickResult {
        if (!Number.isFinite(nowMs)) {
            return { frameIndex: this.frameIndex, droppedFrames: 0, ended: this.state === 'ended', changed: false };
        }
        if (!this.ensureActive() || this.state !== 'playing') {
            return { frameIndex: this.frameIndex, droppedFrames: 0, ended: this.state === 'ended', changed: false };
        }
        const elapsed = Math.max(0, (nowMs - this.playStartedAt) * this.speed);
        let targetTime = this.playStartTimeMs + elapsed;
        let targetIndex: number;
        let wrapped = false;
        if (targetTime >= this.totalDurationMs) {
            if (this.loop) {
                targetTime = targetTime % this.totalDurationMs;
                wrapped = true;
                targetIndex = this.frameIndexForTime(targetTime);
            } else {
                const next = this.frameCount - 1;
                const changed = next !== this.frameIndex;
                const droppedFrames = Math.max(0, next - this.frameIndex - 1);
                this.frameIndex = next;
                this.state = 'ended';
                this.droppedFramesTotal += droppedFrames;
                this.notify();
                return { frameIndex: next, droppedFrames, ended: true, changed };
            }
        } else {
            targetIndex = this.frameIndexForTime(targetTime);
        }
        if (wrapped) {
            // Loop boundary: keep the wrapped fractional playback time so
            // nonuniform frame durations remain exact on subsequent loops.
            this.playStartedAt = nowMs;
            this.playStartTimeMs = targetTime;
        }
        const changed = targetIndex !== this.frameIndex;
        const droppedFrames = targetIndex > this.frameIndex ? Math.max(0, targetIndex - this.frameIndex - 1) : 0;
        if (droppedFrames > 0) {
            this.droppedFramesTotal += droppedFrames;
        }
        this.frameIndex = targetIndex;
        if (changed) {
            this.notify();
        }
        return { frameIndex: targetIndex, droppedFrames, ended: false, changed };
    }

    private frameIndexForTime(timeMs: number): number {
        let low = 0;
        let high = this.frameCount - 1;
        while (low < high) {
            const mid = Math.ceil((low + high) / 2);
            if (this.cumulativeTimesMs[mid] <= timeMs) {
                low = mid;
            } else {
                high = mid - 1;
            }
        }
        return low;
    }

    /** Format exact frame index (1-based) and true elapsed time. */
    describeFrame(index = this.frameIndex): string {
        const safeIndex = Math.min(this.frameCount - 1, Math.max(0, index));
        const timeSeconds = (this.cumulativeTimesMs[safeIndex] ?? 0) / 1000;
        const totalSeconds = this.totalDurationMs / 1000;
        return `Frame ${safeIndex + 1} of ${this.frameCount} · ${timeSeconds.toFixed(3)} s of ${totalSeconds.toFixed(3)} s`;
    }

    dispose(): void {
        this.state = 'disposed';
        this.listeners.clear();
    }
}
