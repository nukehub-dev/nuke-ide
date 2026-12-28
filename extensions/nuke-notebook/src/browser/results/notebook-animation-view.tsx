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
 * Bounded, explicit scientific animation player for validated GIF/WebP bytes.
 *
 * Decoding happens only through ImageDecoder (with a static first-frame
 * fallback), one player runs per active cell container, playback starts only
 * on an explicit gesture, and every decoder/bitmap/canvas/observer/timer is
 * released on replacement or disposal.
 *
 * @module nuke-notebook/browser/results
 */

import * as React from '@theia/core/shared/react';
import * as ReactDOM from '@theia/core/shared/react-dom';
import { NukeDialog, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import {
    ANIMATION_LIMITS,
    AnimationPlaybackController,
    type AnimationPlaybackState,
    type AnimationSpeed,
    type ValidatedAnimationImage
} from './notebook-animation-model';
import { pauseOtherAnimationPlayers, registerAnimationPlayer } from './notebook-animation-player-registry';
import './notebook-animation-view.css';

export interface NotebookAnimationViewProps {
    readonly animation: ValidatedAnimationImage;
    readonly identityKey?: string;
    readonly title?: string;
    readonly onNotice?: (message: string, kind: 'info' | 'warning') => void;
    readonly onShowInResults?: () => void;
    readonly filenameBase?: string;
}

type PlaybackCapability = 'full' | 'static' | 'failed';

interface FrameDecodeFailure {
    readonly frameIndex: number;
    readonly message: string;
}

interface FrameCacheEntry {
    readonly bitmap: ImageBitmap;
    readonly bytes: number;
}

function findEditorContainer(element: HTMLElement | null): Element | undefined {
    if (!element) {
        return undefined;
    }
    return element.closest('.theia-notebook-main-container') ?? element.closest('.nuke-notebook-results-widget') ?? undefined;
}

function decodeBase64(data: string): Uint8Array | undefined {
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

function sanitizeBaseName(base: string | undefined, fallback = 'notebook-animation'): string {
    const cleaned = (base ?? '')
        .replace(/[\u0000-\u001f\u007f]/g, '-')
        .replace(/[\\/:*?"<>|]+/g, '-')
        .replace(/\s+/g, ' ')
        .replace(/\.{2,}/g, '.')
        .replace(/^[.\-\s]+|[.\-\s]+$/g, '')
        .slice(0, 80)
        .trim();
    return cleaned.length > 0 ? cleaned : fallback;
}

const STATE_LABELS: Record<AnimationPlaybackState, string> = {
    poster: 'Paused on first frame',
    loading: 'Loading first frame',
    paused: 'Paused',
    playing: 'Playing',
    ended: 'Ended',
    failed: 'Playback unavailable',
    disposed: 'Disposed'
};

async function createFrameBitmap(source: ImageBitmapSource): Promise<ImageBitmap | undefined> {
    if (typeof createImageBitmap !== 'function') {
        return undefined;
    }
    try {
        return await createImageBitmap(source);
    } catch {
        return undefined;
    }
}

export const NotebookAnimationView: React.FC<NotebookAnimationViewProps> = ({
    animation,
    identityKey,
    title,
    onNotice,
    onShowInResults,
    filenameBase
}) => {
    const rootRef = React.useRef<HTMLDivElement>(null);
    const canvasRef = React.useRef<HTMLCanvasElement>(null);
    const controller = React.useMemo(
        () =>
            new AnimationPlaybackController({
                frameCount: animation.frameCount,
                durationsMs: animation.durationsMs,
                cumulativeTimesMs: animation.cumulativeTimesMs,
                totalDurationMs: animation.totalDurationMs
            }),
        [animation]
    );
    const [, forceRender] = React.useReducer((value: number) => value + 1, 0);
    const [capability, setCapability] = React.useState<PlaybackCapability>('static');
    const [renderedFrame, setRenderedFrame] = React.useState<number | undefined>(undefined);
    const [frameFailure, setFrameFailure] = React.useState<FrameDecodeFailure | undefined>(undefined);
    const [capabilityReason, setCapabilityReason] = React.useState<string | undefined>(undefined);
    const [reducedMotion, setReducedMotion] = React.useState(false);
    const [droppedNotice, setDroppedNotice] = React.useState<string | undefined>(undefined);
    const [localNotice, setLocalNotice] = React.useState<string | undefined>(undefined);
    const [fullViewOpen, setFullViewOpen] = React.useState(false);
    const [fullViewDataUrl, setFullViewDataUrl] = React.useState<string | undefined>(undefined);

    const decoderRef = React.useRef<ImageDecoder | undefined>(undefined);
    const cacheRef = React.useRef<Map<number, FrameCacheEntry>>(new Map());
    const pendingRef = React.useRef<Map<number, Promise<ImageBitmap | undefined>>>(new Map());
    const posterBitmapRef = React.useRef<ImageBitmap | undefined>(undefined);
    const renderedFrameRef = React.useRef<number | undefined>(undefined);
    const frameFailureRef = React.useRef<FrameDecodeFailure | undefined>(undefined);
    const disposedRef = React.useRef(false);
    const seekTokenRef = React.useRef(0);
    const rafRef = React.useRef<number | undefined>(undefined);
    const renderFrameRef = React.useRef<(index: number) => Promise<void>>(async () => undefined);
    const pauseRef = React.useRef<() => void>(() => undefined);
    const onNoticeRef = React.useRef(onNotice);
    onNoticeRef.current = onNotice;

    const clearFrameFailure = React.useCallback(() => {
        if (frameFailureRef.current === undefined) {
            return;
        }
        frameFailureRef.current = undefined;
        setFrameFailure(undefined);
    }, []);

    const markRenderedFrame = React.useCallback(
        (index: number) => {
            renderedFrameRef.current = index;
            clearFrameFailure();
            setRenderedFrame((current) => (current === index ? current : index));
        },
        [clearFrameFailure]
    );

    const releaseBitmaps = React.useCallback(() => {
        const bitmaps = new Set<ImageBitmap>();
        cacheRef.current.forEach((entry) => bitmaps.add(entry.bitmap));
        if (posterBitmapRef.current) {
            bitmaps.add(posterBitmapRef.current);
        }
        cacheRef.current.clear();
        posterBitmapRef.current = undefined;
        for (const bitmap of bitmaps) {
            try {
                bitmap.close?.();
            } catch {
                // Bitmap may already be closed.
            }
        }
    }, []);

    const revisionKey =
        identityKey ?? `${animation.mime}:${animation.width}x${animation.height}:${animation.frameCount}:${animation.data.length}`;
    React.useEffect(() => {
        const unsubscribe = controller.subscribe(() => forceRender());
        return () => {
            unsubscribe();
        };
    }, [controller]);

    // Reset decoder, cache and controller when the animation bytes/revision change.
    React.useEffect(() => {
        disposedRef.current = false;
        seekTokenRef.current += 1;
        renderedFrameRef.current = undefined;
        frameFailureRef.current = undefined;
        setRenderedFrame(undefined);
        setFrameFailure(undefined);
        releaseBitmaps();
        pendingRef.current.clear();
        controller.reset();
        controller.seek(0, 0);
        controller.setReadyState('loading');
        setCapability('static');
        setCapabilityReason(undefined);
        setDroppedNotice(undefined);
        setLocalNotice(undefined);
        setFullViewOpen(false);
        setFullViewDataUrl(undefined);
        if (rafRef.current !== undefined) {
            cancelAnimationFrame(rafRef.current);
            rafRef.current = undefined;
        }
        const canvas = canvasRef.current;
        if (canvas) {
            const context = canvas.getContext('2d');
            context?.clearRect(0, 0, canvas.width, canvas.height);
        }
        return () => {
            disposedRef.current = true;
            seekTokenRef.current += 1;
            try {
                decoderRef.current?.close();
            } catch {
                // Decoder may already be closed.
            }
            decoderRef.current = undefined;
            pendingRef.current.clear();
            releaseBitmaps();
            if (rafRef.current !== undefined) {
                cancelAnimationFrame(rafRef.current);
                rafRef.current = undefined;
            }
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [revisionKey, controller, releaseBitmaps]);

    const drawBitmap = React.useCallback(
        (bitmap: ImageBitmap | undefined) => {
            const canvas = canvasRef.current;
            if (!canvas) {
                return;
            }
            if (canvas.width !== animation.width) {
                canvas.width = animation.width;
            }
            if (canvas.height !== animation.height) {
                canvas.height = animation.height;
            }
            const context = canvas.getContext('2d');
            if (!context) {
                return;
            }
            context.clearRect(0, 0, canvas.width, canvas.height);
            if (bitmap) {
                context.drawImage(bitmap, 0, 0);
            }
        },
        [animation.height, animation.width]
    );

    // Decode the current frame through the bounded rolling cache.
    const renderFrame = React.useCallback(
        async (index: number): Promise<void> => {
            const token = ++seekTokenRef.current;
            clearFrameFailure();
            const decoder = decoderRef.current;
            if (!decoder || disposedRef.current) {
                const poster = posterBitmapRef.current;
                if (poster) {
                    drawBitmap(poster);
                    markRenderedFrame(0);
                }
                return;
            }
            const cached = cacheRef.current.get(index);
            if (cached) {
                drawBitmap(cached.bitmap);
                markRenderedFrame(index);
                return;
            }
            let pending = pendingRef.current.get(index);
            if (!pending) {
                pending = (async () => {
                    try {
                        const { image } = await decoder.decode({ frameIndex: index });
                        try {
                            return await createFrameBitmap(image);
                        } finally {
                            image.close();
                        }
                    } catch {
                        return undefined;
                    }
                })();
                pendingRef.current.set(index, pending);
            }
            const bitmap = await pending;
            if (pendingRef.current.get(index) === pending) {
                pendingRef.current.delete(index);
            }
            if (!bitmap) {
                if (
                    !disposedRef.current &&
                    decoderRef.current === decoder &&
                    token === seekTokenRef.current &&
                    controller.frameIndex === index
                ) {
                    const failure: FrameDecodeFailure = {
                        frameIndex: index,
                        message: `Frame ${index + 1} of ${animation.frameCount} could not be decoded.`
                    };
                    frameFailureRef.current = failure;
                    setFrameFailure(failure);
                }
                return;
            }
            if (disposedRef.current || decoderRef.current !== decoder) {
                bitmap.close?.();
                return;
            }
            const bytes = bitmap.width * bitmap.height * 4;
            const maxCached = Math.max(1, Math.min(3, Math.floor(ANIMATION_LIMITS.maxDecodedCacheBytes / Math.max(1, bytes))));
            cacheRef.current.set(index, { bitmap, bytes });
            // Keep the cache bounded to current plus at most two adjacent frames.
            const entries = [...cacheRef.current.entries()].sort((left, right) => {
                const leftDistance = Math.abs(left[0] - controller.frameIndex);
                const rightDistance = Math.abs(right[0] - controller.frameIndex);
                return leftDistance - rightDistance;
            });
            let totalBytes = entries.reduce((sum, entry) => sum + entry[1].bytes, 0);
            while (entries.length > maxCached || totalBytes > ANIMATION_LIMITS.maxDecodedCacheBytes) {
                const evicted = entries.pop();
                if (!evicted) {
                    break;
                }
                cacheRef.current.delete(evicted[0]);
                totalBytes -= evicted[1].bytes;
                if (evicted[1].bitmap !== posterBitmapRef.current) {
                    try {
                        evicted[1].bitmap.close?.();
                    } catch {
                        // Bitmap may already be closed.
                    }
                }
            }
            if (token === seekTokenRef.current && controller.frameIndex === index && cacheRef.current.get(index)?.bitmap === bitmap) {
                drawBitmap(bitmap);
                markRenderedFrame(index);
            }
        },
        [clearFrameFailure, controller, drawBitmap, markRenderedFrame]
    );
    renderFrameRef.current = renderFrame;

    const capabilityRef = React.useRef(capability);
    capabilityRef.current = capability;

    // Initial decoder/static poster setup.
    React.useEffect(() => {
        const localDisposed = { value: false };
        const token = seekTokenRef.current;
        const load = async (): Promise<void> => {
            const bytes = decodeBase64(animation.data);
            if (!bytes) {
                if (!localDisposed.value) {
                    setCapability('failed');
                    setCapabilityReason('The animation bytes could not be decoded.');
                    controller.setReadyState('failed');
                }
                return;
            }
            const blob = new Blob([bytes.slice().buffer], { type: animation.mime });
            let staticBitmap: ImageBitmap | undefined;
            try {
                staticBitmap = await createFrameBitmap(blob);
            } catch {
                staticBitmap = undefined;
            }
            if (localDisposed.value || token !== seekTokenRef.current) {
                staticBitmap?.close?.();
                return;
            }
            if (staticBitmap) {
                posterBitmapRef.current = staticBitmap;
                drawBitmap(staticBitmap);
                markRenderedFrame(0);
            }
            if (typeof ImageDecoder === 'undefined' || animation.frameCount <= 1) {
                if (staticBitmap) {
                    setCapability('static');
                    setCapabilityReason(
                        animation.frameCount <= 1
                            ? 'This animation contains a single frame.'
                            : 'Animated playback is unavailable in this host; showing the first frame.'
                    );
                    controller.setReadyState('poster');
                } else {
                    setCapability('failed');
                    setCapabilityReason('This host cannot decode the animation image data.');
                    controller.setReadyState('failed');
                }
                return;
            }
            let decoder: ImageDecoder | undefined;
            try {
                decoder = new ImageDecoder({ data: bytes.slice().buffer, type: animation.mime });
                decoderRef.current = decoder;
                await decoder.tracks.ready;
                const track = (
                    decoder.tracks as unknown as { selectedTrack?: { codedWidth?: number; codedHeight?: number; frameCount?: number } }
                ).selectedTrack;
                if (
                    track &&
                    ((typeof track.codedWidth === 'number' && track.codedWidth !== animation.width) ||
                        (typeof track.codedHeight === 'number' && track.codedHeight !== animation.height) ||
                        (typeof track.frameCount === 'number' && track.frameCount > 0 && track.frameCount !== animation.frameCount))
                ) {
                    throw new Error('decoder metadata does not match validated animation bounds');
                }
                const { image } = await decoder.decode({ frameIndex: 0 });
                let firstFrame: ImageBitmap | undefined;
                try {
                    firstFrame = await createFrameBitmap(image);
                } finally {
                    image.close();
                }
                if (localDisposed.value || token !== seekTokenRef.current) {
                    firstFrame?.close?.();
                    return;
                }
                if (!firstFrame) {
                    throw new Error('first frame could not be rasterized');
                }
                const previousPoster = posterBitmapRef.current;
                posterBitmapRef.current = firstFrame;
                if (previousPoster && previousPoster !== firstFrame) {
                    try {
                        previousPoster.close?.();
                    } catch {
                        // Poster may already be closed.
                    }
                }
                cacheRef.current.set(0, { bitmap: firstFrame, bytes: firstFrame.width * firstFrame.height * 4 });
                drawBitmap(firstFrame);
                markRenderedFrame(0);
                setCapability('full');
                setCapabilityReason(undefined);
                controller.setReadyState('poster');
            } catch {
                if (decoder) {
                    try {
                        decoder.close();
                    } catch {
                        // ignore close failure
                    }
                    if (decoderRef.current === decoder) {
                        decoderRef.current = undefined;
                    }
                }
                if (localDisposed.value || token !== seekTokenRef.current) {
                    return;
                }
                if (staticBitmap) {
                    setCapability('static');
                    setCapabilityReason('Animated playback failed to initialize; showing the first frame.');
                    controller.setReadyState('poster');
                } else {
                    setCapability('failed');
                    setCapabilityReason('This host could not decode the animation frames.');
                    controller.setReadyState('failed');
                }
            }
        };
        void load();
        return () => {
            localDisposed.value = true;
        };
    }, [animation, controller, drawBitmap, markRenderedFrame, revisionKey]);

    // Reduced-motion and visibility/offscreen pause behavior.
    React.useEffect(() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
            return undefined;
        }
        const media = window.matchMedia('(prefers-reduced-motion: reduce)');
        const update = (): void => {
            setReducedMotion(media.matches);
            if (media.matches) {
                controller.pause();
            }
        };
        update();
        media.addEventListener?.('change', update);
        return () => media.removeEventListener?.('change', update);
    }, [controller]);

    const pause = React.useCallback(() => {
        controller.pause();
        if (rafRef.current !== undefined) {
            cancelAnimationFrame(rafRef.current);
            rafRef.current = undefined;
        }
    }, [controller]);
    pauseRef.current = pause;

    React.useEffect(() => {
        if (typeof document === 'undefined') {
            return undefined;
        }
        const onVisibility = (): void => {
            if (document.visibilityState === 'hidden') {
                pauseRef.current();
            }
        };
        document.addEventListener('visibilitychange', onVisibility);
        return () => document.removeEventListener('visibilitychange', onVisibility);
    }, []);

    React.useEffect(() => {
        const element = rootRef.current;
        if (!element || typeof IntersectionObserver === 'undefined') {
            return undefined;
        }
        const observer = new IntersectionObserver(
            (entries) => {
                if (entries.some((entry) => !entry.isIntersecting)) {
                    pauseRef.current();
                }
            },
            { threshold: 0.01 }
        );
        observer.observe(element);
        return () => observer.disconnect();
    }, []);

    // Playback loop driven by monotonic time.
    React.useEffect(() => {
        if (controller.state !== 'playing' || capability !== 'full' || reducedMotion) {
            if (rafRef.current !== undefined) {
                cancelAnimationFrame(rafRef.current);
                rafRef.current = undefined;
            }
            return undefined;
        }
        const step = (): void => {
            if (controller.state !== 'playing' || disposedRef.current) {
                rafRef.current = undefined;
                return;
            }
            const result = controller.tick(performance.now());
            if (result.droppedFrames > 0) {
                setDroppedNotice(
                    `Skipped ${result.droppedFrames} display ${result.droppedFrames === 1 ? 'frame' : 'frames'} to keep real-time pace.`
                );
            }
            if (result.changed) {
                void renderFrameRef.current(result.frameIndex);
            }
            if (controller.state === 'playing') {
                rafRef.current = requestAnimationFrame(step);
            } else {
                rafRef.current = undefined;
            }
        };
        rafRef.current = requestAnimationFrame(step);
        return () => {
            if (rafRef.current !== undefined) {
                cancelAnimationFrame(rafRef.current);
                rafRef.current = undefined;
            }
        };
    }, [controller, controller.state, capability, reducedMotion]);

    const pauseOtherPlayers = React.useCallback(() => {
        pauseOtherAnimationPlayers(findEditorContainer(rootRef.current), pauseRef.current);
    }, []);

    React.useEffect(() => {
        const container = findEditorContainer(rootRef.current);
        return registerAnimationPlayer(container, pause);
    }, [pause]);

    const seekTo = React.useCallback(
        (index: number) => {
            const clamped = Math.min(animation.frameCount - 1, Math.max(0, index));
            controller.seek(clamped, performance.now());
            void renderFrameRef.current(clamped);
        },
        [animation.frameCount, controller]
    );

    const playToggle = React.useCallback(() => {
        if (capability !== 'full' || reducedMotion) {
            return;
        }
        if (controller.state === 'playing') {
            pause();
            return;
        }
        if (controller.state === 'ended' && controller.loop) {
            seekTo(0);
        }
        pauseOtherPlayers();
        setDroppedNotice(undefined);
        controller.play(performance.now());
        void renderFrameRef.current(controller.frameIndex);
    }, [capability, controller, pause, pauseOtherPlayers, reducedMotion, seekTo]);

    const stepFrame = React.useCallback(
        (delta: number) => {
            if (capability !== 'full') {
                return;
            }
            pause();
            controller.step(delta, performance.now());
            void renderFrameRef.current(controller.frameIndex);
        },
        [capability, controller, pause]
    );

    const resetPlayback = React.useCallback(() => {
        if (capability !== 'full') {
            return;
        }
        pause();
        controller.reset();
        controller.seek(0, performance.now());
        setDroppedNotice(undefined);
        void renderFrameRef.current(0);
    }, [capability, controller, pause]);

    const saveCurrentFrame = React.useCallback(() => {
        const canvas = canvasRef.current;
        if (!canvas || typeof canvas.toBlob !== 'function' || typeof document === 'undefined' || typeof URL === 'undefined') {
            onNoticeRef.current?.('Saving the current frame is unavailable in this environment.', 'warning');
            return;
        }
        if (disposedRef.current || renderedFrameRef.current !== controller.frameIndex) {
            onNoticeRef.current?.('Wait for the current frame to finish decoding before saving.', 'warning');
            return;
        }
        const requestedFrame = controller.frameIndex;
        const token = seekTokenRef.current;
        const filename = `${sanitizeBaseName(filenameBase ?? title, 'notebook-animation')}-frame-${requestedFrame + 1}.png`;
        canvas.toBlob((blob) => {
            if (disposedRef.current || token !== seekTokenRef.current) {
                return;
            }
            if (!blob) {
                onNoticeRef.current?.('The current frame could not be saved.', 'warning');
                return;
            }
            let url: string | undefined;
            let anchor: HTMLAnchorElement | undefined;
            try {
                url = URL.createObjectURL(blob);
                anchor = document.createElement('a');
                anchor.href = url;
                anchor.download = filename;
                anchor.rel = 'noopener';
                anchor.style.display = 'none';
                (document.body ?? document.documentElement).appendChild(anchor);
                anchor.click();
                const message = `Saved frame ${requestedFrame + 1} as ${filename}. The notebook was not modified.`;
                setLocalNotice(message);
                onNoticeRef.current?.(message, 'info');
            } catch {
                onNoticeRef.current?.('The current frame could not be saved.', 'warning');
            } finally {
                anchor?.remove();
                const active = url;
                if (active && typeof setTimeout === 'function') {
                    setTimeout(() => {
                        try {
                            URL.revokeObjectURL(active);
                        } catch {
                            // ignore unload
                        }
                    }, 1000);
                }
            }
        }, 'image/png');
    }, [controller, filenameBase, title]);

    const openFullView = React.useCallback(() => {
        if (capability === 'failed' || renderedFrameRef.current !== controller.frameIndex) {
            return;
        }
        pause();
        const canvas = canvasRef.current;
        const dataUrl = canvas && typeof canvas.toDataURL === 'function' ? canvas.toDataURL('image/png') : undefined;
        setFullViewDataUrl(dataUrl);
        setFullViewOpen(true);
    }, [capability, pause]);

    const displayedFrame = renderedFrame ?? 0;
    const frameDescription = controller.describeFrame(displayedFrame);
    const requestedFrameDescription = controller.describeFrame();
    const currentFrameFailure = frameFailure && frameFailure.frameIndex === controller.frameIndex ? frameFailure : undefined;
    const frameReady = capability !== 'failed' && renderedFrame === controller.frameIndex;
    const pendingFrame = capability === 'full' && renderedFrame !== controller.frameIndex && currentFrameFailure === undefined;
    let statusLabel = STATE_LABELS[controller.state];
    if (controller.state === 'poster') {
        statusLabel = displayedFrame === 0 ? 'Paused on first frame' : 'Paused';
    }
    if (currentFrameFailure) {
        statusLabel = 'Frame decode failed';
    }
    const canPlay = capability === 'full' && !reducedMotion;
    const titleText = title ?? 'Animation';
    const playLabel = controller.state === 'playing' ? 'Pause' : 'Play';
    const dialog = fullViewOpen ? (
        <NukeDialog
            title={`${titleText} · ${frameDescription}`}
            onClose={() => setFullViewOpen(false)}
            maxWidth="min(1040px, 96vw)"
            className="nuke-notebook-animation-dialog"
            footer={
                <div className="nuke-notebook-animation-dialog-actions" role="group" aria-label="Animation frame actions">
                    <button type="button" className="nuke-notebook-animation-button" onClick={saveCurrentFrame} disabled={!frameReady}>
                        Save current frame
                    </button>
                    <button type="button" className="nuke-notebook-animation-button" onClick={() => setFullViewOpen(false)}>
                        Close
                    </button>
                </div>
            }
        >
            {fullViewDataUrl ? (
                <img
                    className="nuke-notebook-animation-full-image"
                    src={fullViewDataUrl}
                    alt={`${titleText}, ${frameDescription}`}
                    width={animation.width}
                    height={animation.height}
                />
            ) : (
                <p role="note">The current frame is unavailable for full view.</p>
            )}
        </NukeDialog>
    ) : null;

    return (
        <section
            ref={rootRef}
            className="nuke-notebook-animation-view"
            data-animation-identity={revisionKey}
            data-playback-state={controller.state}
            data-playback-capability={capability}
            data-rendered-frame={renderedFrame === undefined ? '' : String(renderedFrame)}
            data-frame-failure={currentFrameFailure ? String(currentFrameFailure.frameIndex) : ''}
            aria-label={`${titleText} (${animation.frameCount} frames, ${animation.width} by ${animation.height} pixels)`}
        >
            <header className="nuke-notebook-animation-header">
                <div className="nuke-notebook-animation-heading">
                    <span className="nuke-notebook-animation-title">{titleText}</span>
                    <span className="nuke-notebook-animation-meta">
                        {animation.width}×{animation.height} · {animation.frameCount} {animation.frameCount === 1 ? 'frame' : 'frames'}
                    </span>
                </div>
                <div className="nuke-notebook-animation-header-actions">
                    {onShowInResults && (
                        <button type="button" className="nuke-notebook-animation-link" onClick={onShowInResults}>
                            Show in Results
                        </button>
                    )}
                </div>
            </header>
            <div className="nuke-notebook-animation-stage">
                <canvas
                    ref={canvasRef}
                    className="nuke-notebook-animation-canvas"
                    width={animation.width}
                    height={animation.height}
                    role="img"
                    aria-label={`${titleText}: ${statusLabel}. ${frameDescription}. ${animation.width} by ${animation.height} pixels.`}
                />
            </div>
            <div className="nuke-notebook-animation-controls" role="group" aria-label="Animation playback controls">
                <Tooltip
                    content={reducedMotion ? 'Reduced motion is enabled; use Previous or Next to step frames.' : playLabel}
                    position="top"
                >
                    <button
                        type="button"
                        className="nuke-notebook-animation-button nuke-notebook-animation-primary"
                        aria-label={playLabel}
                        disabled={!canPlay}
                        onClick={playToggle}
                    >
                        <span
                            className={`codicon ${controller.state === 'playing' ? 'codicon-debug-pause' : 'codicon-play'} nuke-notebook-animation-icon`}
                            aria-hidden="true"
                        />
                        <span>{playLabel}</span>
                    </button>
                </Tooltip>
                <Tooltip content="Previous frame" position="top">
                    <button
                        type="button"
                        className="nuke-notebook-animation-button"
                        aria-label="Previous frame"
                        disabled={capability !== 'full' || controller.frameIndex <= 0}
                        onClick={() => stepFrame(-1)}
                    >
                        <span className="codicon codicon-chevron-left nuke-notebook-animation-icon" aria-hidden="true" />
                    </button>
                </Tooltip>
                <Tooltip content="Next frame" position="top">
                    <button
                        type="button"
                        className="nuke-notebook-animation-button"
                        aria-label="Next frame"
                        disabled={capability !== 'full' || controller.frameIndex >= animation.frameCount - 1}
                        onClick={() => stepFrame(1)}
                    >
                        <span className="codicon codicon-chevron-right nuke-notebook-animation-icon" aria-hidden="true" />
                    </button>
                </Tooltip>
                <input
                    type="range"
                    className="nuke-notebook-animation-slider"
                    aria-label="Animation frame"
                    aria-valuetext={currentFrameFailure ? `${requestedFrameDescription} · frame decode failed` : requestedFrameDescription}
                    min={0}
                    max={Math.max(0, animation.frameCount - 1)}
                    step={1}
                    value={controller.frameIndex}
                    disabled={capability !== 'full'}
                    onChange={(event) => seekTo(Number(event.target.value))}
                />
                <label className="nuke-notebook-animation-inline-field">
                    <span>Speed</span>
                    <select
                        aria-label="Playback speed"
                        value={String(controller.speed)}
                        disabled={capability !== 'full'}
                        onChange={(event) => controller.setSpeed(Number(event.target.value) as AnimationSpeed)}
                    >
                        <option value="0.5">0.5×</option>
                        <option value="1">1×</option>
                        <option value="2">2×</option>
                    </select>
                </label>
                <label className="nuke-notebook-animation-checkbox">
                    <input
                        type="checkbox"
                        checked={controller.loop}
                        disabled={capability !== 'full'}
                        onChange={(event) => controller.setLoop(event.target.checked)}
                    />
                    <span>Loop</span>
                </label>
                <button type="button" className="nuke-notebook-animation-button" disabled={capability !== 'full'} onClick={resetPlayback}>
                    Reset
                </button>
                <button type="button" className="nuke-notebook-animation-button" onClick={openFullView} disabled={!frameReady}>
                    Full view
                </button>
                <button type="button" className="nuke-notebook-animation-button" onClick={saveCurrentFrame} disabled={!frameReady}>
                    Save current frame
                </button>
            </div>
            <p className="nuke-notebook-animation-status" role="status">
                {statusLabel} · {frameDescription}
                {controller.droppedFramesTotal > 0 ? ` · ${controller.droppedFramesTotal} display frames skipped` : ''}
            </p>
            {currentFrameFailure && (
                <p className="nuke-notebook-animation-note nuke-notebook-animation-error" role="alert">
                    {currentFrameFailure.message} Showing frame {displayedFrame + 1} of {animation.frameCount}.
                </p>
            )}
            {pendingFrame && (
                <p className="nuke-notebook-animation-note" role="status">
                    Decoding frame {controller.frameIndex + 1} of {animation.frameCount}…
                </p>
            )}
            {reducedMotion && (
                <p className="nuke-notebook-animation-note" role="note">
                    Reduced motion is enabled. Playback is paused; use Previous and Next to step through exact frames.
                </p>
            )}
            {droppedNotice && (
                <p className="nuke-notebook-animation-note" role="status">
                    {droppedNotice}
                </p>
            )}
            {capabilityReason && (
                <p className="nuke-notebook-animation-note" role="note">
                    {capabilityReason}
                </p>
            )}
            {localNotice && (
                <p className="nuke-notebook-animation-note" role="status">
                    {localNotice}
                </p>
            )}
            {animation.warnings.length > 0 && (
                <p className="nuke-notebook-animation-note" role="note">
                    {animation.warnings.join(' ')}
                </p>
            )}
            <p className="nuke-notebook-animation-note">
                Frame times are stored in the animation; playback speed is a separate view setting. The notebook was not modified.
            </p>
            {dialog && typeof document !== 'undefined' && document.body ? ReactDOM.createPortal(dialog, document.body) : dialog}
        </section>
    );
};

export default NotebookAnimationView;
