// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { describe, expect, it } from 'vitest';
import { ANIMATION_LIMITS, AnimationPlaybackController, parseAnimatedImageBase64 } from './notebook-animation-model';

// Tiny synthetic 4x3 RGB frames generated with Pillow: red, green, blue.
const GIF_BASE64 =
    'R0lGODlhBAADAIEAAP8AAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEBAAAh+QQICgAAACwAAAAABAADAAAICAABCBxIUGBAACH5BAgUAAAALAAAAAAEAAMAgQD/AAAAAAAAAAAAAAgIAAEIHEhQYEAAIfkECB4AAAAsAAAAAAQAAwCBAAD/AAAAAAAAAAAACAgAAQgcSFBgQAA7';
const WEBP_BASE64 =
    'UklGRrQAAABXRUJQVlA4WAoAAAACAAAAAwAAAgAAQU5JTQYAAAAAAAAAAQBBTk1GKAAAAAAAAAAAAAMAAAIAAGQAAAJWUDhMDwAAAC8DgAAABxD9j/4HIqL/AQBBTk1GKAAAAAAAAAAAAAMAAAIAAMgAAABWUDhMDwAAAC8DgAAAB9D/iP4HIqL/AQBBTk1GKAAAAAAAAAAAAAMAAAIAACwBAABWUDhMDwAAAC8DgAAABxDR//4HIqL/AQA=';

describe('an animated image header validation', () => {
    it('parses real Pillow GIF and WebP frame counts, dimensions, durations and cumulative time', () => {
        for (const [mime, data] of [
            ['image/gif', GIF_BASE64],
            ['image/webp', WEBP_BASE64]
        ] as const) {
            const parsed = parseAnimatedImageBase64(data, mime);
            expect(parsed.ok, `${mime} should parse`).toBe(true);
            if (!parsed.ok) {
                continue;
            }
            expect(parsed.animation).toMatchObject({
                mime,
                width: 4,
                height: 3,
                frameCount: 3,
                durationsMs: [100, 200, 300],
                cumulativeTimesMs: [0, 100, 300],
                totalDurationMs: 600,
                pixelsPerFrame: 12,
                decodedBytesCumulative: 144,
                loopCount: 1
            });
            expect(parsed.animation.warnings).toEqual([]);
        }
    });

    it('rejects malformed base64, wrong signatures, truncated containers and invalid dimensions', () => {
        expect(parseAnimatedImageBase64('', 'image/gif')).toMatchObject({ ok: false });
        expect(parseAnimatedImageBase64('%%%%', 'image/gif')).toMatchObject({ ok: false });
        expect(parseAnimatedImageBase64(GIF_BASE64, 'image/png')).toMatchObject({ ok: false });
        expect(parseAnimatedImageBase64(Buffer.from('not a gif').toString('base64'), 'image/gif')).toMatchObject({ ok: false });
        expect(parseAnimatedImageBase64(Buffer.from('not a webp').toString('base64'), 'image/webp')).toMatchObject({ ok: false });
        // Truncate the GIF after the header and first frame.
        const bytes = Buffer.from(GIF_BASE64, 'base64');
        expect(parseAnimatedImageBase64(bytes.subarray(0, 40).toString('base64'), 'image/gif')).toMatchObject({ ok: false });
        // Static WebP is not accepted as an animation.
        const staticWebp = Buffer.from(WEBP_BASE64, 'base64');
        // Corrupt the animation flag in the VP8X header.
        const corrupted = Buffer.from(staticWebp);
        corrupted[20] &= ~0x02;
        expect(parseAnimatedImageBase64(corrupted.toString('base64'), 'image/webp')).toMatchObject({ ok: false });
    });

    it('enforces encoded, frame, pixel and cumulative work budgets before decoding', () => {
        const oversized = Buffer.alloc(ANIMATION_LIMITS.maxEncodedBytes + 16).toString('base64');
        expect(parseAnimatedImageBase64(oversized, 'image/gif')).toMatchObject({ ok: false });
        const gif = Buffer.from(GIF_BASE64, 'base64');
        // Logical screen width/height at bytes 6..9 (little endian) — make a 5000x5000 screen.
        const huge = Buffer.from(gif);
        huge.writeUInt16LE(5000, 6);
        huge.writeUInt16LE(5000, 8);
        // Frame rect must stay inside the enlarged screen, widths unchanged.
        expect(parseAnimatedImageBase64(huge.toString('base64'), 'image/gif')).toMatchObject({
            ok: false,
            reason: expect.stringContaining('frame limit')
        });
        // A zero-delay GIF uses the bounded 100 ms default with a disclosure warning.
        const zeroDelay = Buffer.from(gif);
        let offset = zeroDelay.indexOf(Buffer.from([0x21, 0xf9, 0x04]));
        if (offset >= 0) {
            zeroDelay.writeUInt16LE(0, offset + 4);
        }
        const parsed = parseAnimatedImageBase64(zeroDelay.toString('base64'), 'image/gif');
        if (parsed.ok) {
            expect(parsed.animation.durationsMs[0]).toBe(ANIMATION_LIMITS.defaultZeroDelayMs);
            expect(parsed.animation.warnings.join(' ')).toContain('100 ms');
        }
    });
});

describe('AnimationPlaybackController monotonic playback', () => {
    function controllerFor(durations = [100, 200, 300]) {
        const cumulativeTimesMs: number[] = [];
        let total = 0;
        for (const duration of durations) {
            cumulativeTimesMs.push(total);
            total += duration;
        }
        return new AnimationPlaybackController({
            frameCount: durations.length,
            durationsMs: durations,
            cumulativeTimesMs,
            totalDurationMs: total
        });
    }

    it('opens paused on frame 0 and only advances after an explicit play gesture', () => {
        const controller = controllerFor();
        expect(controller.state).toBe('poster');
        expect(controller.frameIndex).toBe(0);
        expect(controller.tick(1000)).toMatchObject({ changed: false, frameIndex: 0, ended: false });
        controller.play(1000);
        expect(controller.state).toBe('playing');
        expect(controller.tick(1050)).toMatchObject({ frameIndex: 0, droppedFrames: 0, changed: false });
        expect(controller.tick(1100)).toMatchObject({ frameIndex: 1, droppedFrames: 0, changed: true });
        expect(controller.tick(1250)).toMatchObject({ frameIndex: 1, changed: false });
        expect(controller.tick(1300)).toMatchObject({ frameIndex: 2, changed: true });
        expect(controller.tick(1600)).toMatchObject({ frameIndex: 2, ended: true, changed: false });
        expect(controller.state).toBe('ended');
        expect(controller.describeFrame()).toBe('Frame 3 of 3 · 0.300 s of 0.600 s');
    });

    it('honors nonuniform frame times, speed multipliers and loop boundary', () => {
        const controller = controllerFor([100, 200, 300]);
        controller.setSpeed(2);
        controller.play(0);
        expect(controller.tick(50)).toMatchObject({ frameIndex: 1 });
        expect(controller.tick(100)).toMatchObject({ frameIndex: 1 });
        expect(controller.tick(150)).toMatchObject({ frameIndex: 2 });
        expect(controller.tick(200)).toMatchObject({ frameIndex: 2 });
        // At speed 2 the 600 ms timeline ends at tick 300 ms.
        expect(controller.tick(300)).toMatchObject({ frameIndex: 2, ended: true });
        controller.setLoop(true);
        const looped = controllerFor([100, 100]);
        looped.setLoop(true);
        looped.play(0);
        expect(looped.tick(100)).toMatchObject({ frameIndex: 1, ended: false, changed: true });
        expect(looped.tick(250)).toMatchObject({ frameIndex: 0, ended: false, changed: true });
        // Loop boundary resets clock origin so subsequent nonuniform times stay exact.
        expect(looped.tick(350)).toMatchObject({ frameIndex: 1, ended: false });
        expect(looped.tick(450)).toMatchObject({ frameIndex: 0, ended: false });
    });

    it('reports dropped display frames when real-time playback falls behind', () => {
        const controller = controllerFor([100, 100, 100, 100, 100]);
        // Make the controller look like it is playing from frame 0 at t=0.
        controller.play(0);
        const tick = controller.tick(390);
        expect(tick).toMatchObject({ frameIndex: 3, droppedFrames: 2, ended: false });
        expect(controller.droppedFramesTotal).toBe(2);
    });

    it('never skips frames in paused step mode and rejects stale/nonfinite time steps', () => {
        const controller = controllerFor([100, 200, 300]);
        controller.step(1);
        expect(controller.frameIndex).toBe(1);
        controller.step(1);
        expect(controller.frameIndex).toBe(2);
        controller.step(1);
        expect(controller.frameIndex).toBe(2);
        controller.seek(0);
        expect(controller.frameIndex).toBe(0);
        controller.seek(-4);
        expect(controller.frameIndex).toBe(0);
        controller.seek(99);
        expect(controller.frameIndex).toBe(2);
        expect(
            () =>
                new AnimationPlaybackController({
                    frameCount: 2,
                    durationsMs: [100],
                    cumulativeTimesMs: [0],
                    totalDurationMs: 100
                })
        ).toThrow();
    });

    it('pauses, resets and disposes without notifying disposed listeners', () => {
        const controller = controllerFor([100, 200]);
        let notifications = 0;
        controller.subscribe(() => {
            notifications += 1;
        });
        controller.play(0);
        controller.pause();
        expect(controller.state).toBe('paused');
        controller.seek(1);
        controller.reset();
        expect(controller.frameIndex).toBe(0);
        expect(controller.state).toBe('poster');
        const count = notifications;
        controller.dispose();
        controller.play(1000);
        controller.seek(1);
        expect(notifications).toBe(count);
        expect(controller.state).toBe('disposed');
    });

    it('clamps single-frame animations to an ended state without a playback loop', () => {
        const controller = controllerFor([100]);
        controller.play(0);
        expect(controller.state).toBe('ended');
        expect(controller.frameIndex).toBe(0);
        expect(controller.tick(500)).toMatchObject({ frameIndex: 0, ended: true, changed: false });
    });
});
