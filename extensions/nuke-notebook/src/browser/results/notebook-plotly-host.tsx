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
 * Host presentation for validated advanced Plotly figures: explicit activation
 * for 3D/frames, safe poster fallback, single host toolbar, bounded frame
 * playback and single-scene maximize mode. Heavy Plotly.js code loads lazily
 * inside NotebookPlotlyView and never runs for saved-data validation.
 *
 * @module nuke-notebook/browser/results
 */

import * as React from '@theia/core/shared/react';
import { Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import { useDialogFocusTrap } from 'nuke-essentials/lib/theme/browser/components/dialog-focus';
import type { NukeNotebookSceneRegistry, NotebookSceneSlot } from 'nuke-core/lib/common/notebook-scene-protocol';
import type { SafeOutputProjection } from '../../common/notebook-trust-policy';
import { AnimationPlaybackController, type AnimationSpeed } from './notebook-animation-model';
import type { NormalizedPlotlyFigure, NormalizedPlotlyFrame, NormalizedPlotlyTrace } from './notebook-plotly-model';
import { NotebookPlotlyView, type NotebookPlotlyViewApi, type PlotlyViewStatus } from './notebook-plotly-view';
import { NotebookImageView } from './notebook-image-viewer';
import { cadQueryMesh } from './notebook-cadquery-mesh';
import { NotebookMeshView } from './notebook-mesh-view';
import './notebook-plotly-host.css';

export interface NotebookPlotlyHostProps {
    readonly figure: NormalizedPlotlyFigure;
    readonly identityKey?: string;
    readonly title?: string;
    readonly filenameBase?: string;
    readonly fallback?: SafeOutputProjection;
    readonly pinned?: boolean;
    readonly height?: number;
    readonly compact?: boolean;
    readonly sceneRegistry?: NukeNotebookSceneRegistry;
    readonly sceneOwnerKey?: string;
    readonly onPin?: () => void;
    readonly onShowInResults?: () => void;
    readonly onCopyText?: () => void;
    readonly onNotice?: (message: string, kind?: 'info' | 'warning') => void;
}

const DEFAULT_FRAME_DURATION_MS = 500;
const FRAME_DURATION_MAX_MS = 60_000;

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function mergeFrameValue(base: unknown, patch: unknown): unknown {
    if (Array.isArray(patch)) {
        return patch.map((entry) => (isPlainObject(entry) ? { ...entry } : entry));
    }
    if (isPlainObject(base) && isPlainObject(patch)) {
        const result: Record<string, unknown> = { ...base };
        for (const [key, value] of Object.entries(patch)) {
            result[key] = key in result ? mergeFrameValue(result[key], value) : cloneFrameValue(value);
        }
        return result;
    }
    return cloneFrameValue(patch);
}

function cloneFrameValue(value: unknown): unknown {
    if (Array.isArray(value)) {
        return value.map((entry) => cloneFrameValue(entry));
    }
    if (isPlainObject(value)) {
        const result: Record<string, unknown> = {};
        for (const [key, entry] of Object.entries(value)) {
            result[key] = cloneFrameValue(entry);
        }
        return result;
    }
    return value;
}

/**
 * Apply Plotly frames 0..frameIndex cumulatively onto copies of the base
 * traces. Returns the base figure for negative indexes and a new figure
 * revision per frame so the mounted view reacts exactly once.
 */
export function applyPlotlyFrames(figure: NormalizedPlotlyFigure, frameIndex: number): NormalizedPlotlyFigure {
    const frames = figure.frames;
    if (!frames || frames.length === 0 || frameIndex < 0) {
        return figure;
    }
    const targetIndex = Math.min(frames.length - 1, Math.trunc(frameIndex));
    const traces = figure.data.map((trace) => cloneFrameValue(trace) as NormalizedPlotlyTrace);
    for (let index = 0; index <= targetIndex; index += 1) {
        const frame: NormalizedPlotlyFrame | undefined = frames[index];
        if (!frame) {
            continue;
        }
        for (const update of frame.updates) {
            const current = traces[update.traceIndex];
            if (!current) {
                continue;
            }
            const patch = update.data as unknown;
            traces[update.traceIndex] = {
                ...(patch as object),
                ...current,
                ...(mergeFrameValue(current, patch) as object)
            } as unknown as NormalizedPlotlyTrace;
        }
    }
    return {
        ...figure,
        data: traces,
        revision: `${figure.revision}:frame:${targetIndex}`
    };
}

function frameDurations(figure: NormalizedPlotlyFigure): { durations: number[]; known: boolean } {
    const frames = figure.frames ?? [];
    if (figure.frameDurationsMs && figure.frameDurationsMs.length === frames.length) {
        return { durations: [...figure.frameDurationsMs], known: true };
    }
    return {
        durations: frames.map((frame) =>
            typeof frame.durationMs === 'number' &&
            Number.isFinite(frame.durationMs) &&
            frame.durationMs > 0 &&
            frame.durationMs <= FRAME_DURATION_MAX_MS
                ? frame.durationMs
                : DEFAULT_FRAME_DURATION_MS
        ),
        known: false
    };
}

function sanitizeBaseName(base: string | undefined, fallback = 'plotly-figure'): string {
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

interface ActionButtonProps {
    readonly label: string;
    readonly tooltip: string;
    readonly icon: string;
    readonly pressed?: boolean;
    readonly disabled?: boolean;
    readonly onClick: () => void;
}

function PlotlyActionButton({ label, tooltip, icon, pressed, disabled, onClick }: ActionButtonProps): React.ReactElement {
    const button = (
        <button
            type="button"
            className={`nuke-notebook-plotly-action${pressed ? ' active' : ''}`}
            aria-label={label}
            aria-pressed={pressed === undefined ? undefined : pressed}
            disabled={disabled}
            onClick={onClick}
        >
            <span className={`${icon} nuke-notebook-plotly-action-icon`} aria-hidden="true" />
            <span className="nuke-notebook-plotly-action-label">{label}</span>
        </button>
    );
    return (
        <Tooltip content={tooltip} position="bottom">
            {button}
        </Tooltip>
    );
}

interface PlaybackTimeline {
    readonly controller: AnimationPlaybackController;
    readonly durations: readonly number[];
    readonly knownTimes: boolean;
}

export const NotebookPlotlyHost: React.FC<NotebookPlotlyHostProps> = ({
    figure,
    identityKey,
    title,
    filenameBase,
    fallback,
    pinned,
    height = 320,
    compact,
    sceneRegistry,
    sceneOwnerKey,
    onPin,
    onShowInResults,
    onCopyText,
    onNotice
}) => {
    const requiresActivation = figure.is3d || figure.hasFrames;
    const frames = figure.frames ?? [];
    const hasFrames = figure.hasFrames && frames.length > 0;
    const [activated, setActivated] = React.useState(!requiresActivation);
    const [status, setStatus] = React.useState<PlotlyViewStatus>('loading');
    const [statusDetail, setStatusDetail] = React.useState<string | undefined>(undefined);
    const [maximized, setMaximized] = React.useState(false);
    const [wheelZoomEnabled, setWheelZoomEnabled] = React.useState(false);
    const [frameIndex, setFrameIndex] = React.useState(0);
    const [reducedMotion, setReducedMotion] = React.useState(false);
    const [localNotice, setLocalNotice] = React.useState<string | undefined>(undefined);
    const [, forceRender] = React.useReducer((value: number) => value + 1, 0);
    const apiRef = React.useRef<NotebookPlotlyViewApi | undefined>(undefined);
    const slotRef = React.useRef<NotebookSceneSlot | undefined>(undefined);
    const rafRef = React.useRef<number | undefined>(undefined);
    const rootRef = React.useRef<HTMLDivElement>(null);
    const inlineHeight = React.useRef(0);
    const maximizeTriggerRef = React.useRef<HTMLElement | null>(null);
    const revisionKey = `${identityKey ?? figure.revision}:${figure.revision}`;
    const onNoticeRef = React.useRef(onNotice);
    onNoticeRef.current = onNotice;

    const timeline = React.useMemo<PlaybackTimeline | undefined>(() => {
        if (!hasFrames) {
            return undefined;
        }
        const { durations, known } = frameDurations(figure);
        if (durations.length === 0) {
            return undefined;
        }
        const cumulativeTimesMs: number[] = [];
        let total = 0;
        for (const duration of durations) {
            cumulativeTimesMs.push(total);
            total += duration;
        }
        return {
            controller: new AnimationPlaybackController({
                frameCount: durations.length,
                durationsMs: durations,
                cumulativeTimesMs,
                totalDurationMs: total
            }),
            durations,
            knownTimes: known
        };
    }, [revisionKey, hasFrames]);

    // Reset activation/frame state when the validated figure identity changes.
    React.useEffect(() => {
        setActivated(!requiresActivation);
        setFrameIndex(0);
        setStatus('loading');
        setStatusDetail(undefined);
        setMaximized(false);
        maximizeTriggerRef.current = null;
        setWheelZoomEnabled(false);
        setLocalNotice(undefined);
        return () => {
            if (timeline) {
                timeline.controller.dispose();
            }
        };
    }, [revisionKey, requiresActivation, timeline]);

    React.useEffect(() => {
        if (!timeline) {
            return undefined;
        }
        return timeline.controller.subscribe(() => {
            setFrameIndex(timeline.controller.frameIndex);
            forceRender();
        });
    }, [timeline]);

    // Release WebGL scene budget slot and maximize mode on unmount/replacement/trust change.
    const releaseSlot = React.useCallback(() => {
        const slot = slotRef.current;
        slotRef.current = undefined;
        slot?.dispose();
    }, []);

    React.useEffect(() => {
        return () => {
            releaseSlot();
            if (rafRef.current !== undefined) {
                cancelAnimationFrame(rafRef.current);
                rafRef.current = undefined;
            }
        };
    }, [revisionKey, releaseSlot]);

    React.useEffect(() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
            return undefined;
        }
        const media = window.matchMedia('(prefers-reduced-motion: reduce)');
        const update = (): void => {
            setReducedMotion(media.matches);
            if (media.matches) {
                timeline?.controller.pause();
            }
        };
        update();
        media.addEventListener?.('change', update);
        return () => media.removeEventListener?.('change', update);
    }, [timeline]);

    React.useEffect(() => {
        if (typeof document === 'undefined') {
            return undefined;
        }
        const onVisibility = (): void => {
            if (document.visibilityState === 'hidden') {
                timeline?.controller.pause();
            }
        };
        document.addEventListener('visibilitychange', onVisibility);
        return () => document.removeEventListener('visibilitychange', onVisibility);
    }, [timeline]);

    const closeMaximized = React.useCallback(() => {
        setMaximized(false);
        const trigger = maximizeTriggerRef.current;
        maximizeTriggerRef.current = null;
        if (!trigger || !trigger.isConnected) {
            return;
        }
        if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
            window.requestAnimationFrame(() => trigger.focus({ preventScroll: true }));
        } else {
            trigger.focus({ preventScroll: true });
        }
    }, []);

    const toggleMaximized = React.useCallback(() => {
        if (maximized) {
            closeMaximized();
            return;
        }
        maximizeTriggerRef.current =
            typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : null;
        inlineHeight.current = rootRef.current?.getBoundingClientRect().height ?? 0;
        setMaximized(true);
    }, [closeMaximized, maximized]);

    const maximizedDialogRef = useDialogFocusTrap<HTMLDivElement>({
        enabled: maximized,
        onEscape: closeMaximized
    });

    // Promote the existing plot to the browser's top layer. Reparenting a React
    // portal here would rebuild the WebGL scene and discard the user's camera.
    React.useLayoutEffect(() => {
        const host = maximizedDialogRef.current;
        if (!maximized || !host?.showPopover || !host.isConnected) {
            return;
        }
        host.setAttribute('popover', 'manual');
        host.showPopover();
        return () => {
            if (host.matches(':popover-open')) {
                host.hidePopover();
            }
            host.removeAttribute('popover');
        };
    }, [maximized, maximizedDialogRef]);

    // Frame playback loop (monotonic time; explicit gesture only).
    React.useEffect(() => {
        if (!timeline || timeline.controller.state !== 'playing' || reducedMotion) {
            if (rafRef.current !== undefined) {
                cancelAnimationFrame(rafRef.current);
                rafRef.current = undefined;
            }
            return undefined;
        }
        const step = (): void => {
            if (timeline.controller.state !== 'playing') {
                rafRef.current = undefined;
                return;
            }
            const result = timeline.controller.tick(performance.now());
            if (result.droppedFrames > 0) {
                const message = `Skipped ${result.droppedFrames} display ${result.droppedFrames === 1 ? 'frame' : 'frames'} to keep real-time pace.`;
                setLocalNotice(message);
                onNoticeRef.current?.(message, 'warning');
            }
            if (result.changed) {
                setFrameIndex(result.frameIndex);
            }
            if (timeline.controller.state === 'playing') {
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
    }, [timeline, timeline?.controller.state, reducedMotion]);

    const displayFigure = React.useMemo(() => {
        if (!hasFrames) {
            return figure;
        }
        return applyPlotlyFrames(figure, frameIndex);
    }, [figure, frameIndex, hasFrames]);

    const activate = React.useCallback(() => {
        if (requiresActivation && figure.is3d && sceneRegistry) {
            if (slotRef.current) {
                return;
            }
            const slot = sceneRegistry.acquireSceneSlot(sceneOwnerKey ?? 'notebook');
            if (!slot) {
                const message =
                    'Another 3D preview is already active. Close it first (limit 2 per notebook, 4 across NukeIDE) and try again.';
                setLocalNotice(message);
                onNoticeRef.current?.(message, 'warning');
                return;
            }
            slotRef.current = slot;
        }
        setStatus('loading');
        setStatusDetail(undefined);
        setActivated(true);
    }, [figure.is3d, requiresActivation, sceneOwnerKey, sceneRegistry]);

    const returnToPoster = React.useCallback(() => {
        if (maximized) {
            closeMaximized();
        }
        timeline?.controller.pause();
        apiRef.current?.purge();
        apiRef.current = undefined;
        releaseSlot();
        setActivated(false);
        setStatus('loading');
    }, [closeMaximized, maximized, releaseSlot, timeline]);

    const exportPng = React.useCallback(async () => {
        const api = apiRef.current;
        if (!api) {
            return;
        }
        try {
            const dataUrl = await api.exportPng();
            if (!dataUrl || !dataUrl.startsWith('data:image/png;base64,') || typeof document === 'undefined') {
                onNoticeRef.current?.('The Plotly figure could not be exported as PNG.', 'warning');
                return;
            }
            const filename = `${sanitizeBaseName(filenameBase ?? title)}.png`;
            const anchor = document.createElement('a');
            anchor.href = dataUrl;
            anchor.download = filename;
            anchor.rel = 'noopener';
            anchor.style.display = 'none';
            (document.body ?? document.documentElement).appendChild(anchor);
            try {
                anchor.click();
            } finally {
                anchor.remove();
            }
            const message = `Exported ${filename}. The notebook was not modified.`;
            setLocalNotice(message);
            onNoticeRef.current?.(message, 'info');
        } catch {
            onNoticeRef.current?.('The Plotly figure could not be exported as PNG.', 'warning');
        }
    }, [filenameBase, title]);

    const playToggle = React.useCallback(() => {
        if (!timeline || reducedMotion) {
            return;
        }
        if (timeline.controller.state === 'playing') {
            timeline.controller.pause();
            return;
        }
        timeline.controller.play(performance.now());
        setLocalNotice(undefined);
    }, [reducedMotion, timeline]);

    const stepFrame = React.useCallback(
        (delta: number) => {
            if (!timeline) {
                return;
            }
            timeline.controller.pause();
            timeline.controller.step(delta, performance.now());
        },
        [timeline]
    );

    const seekFrame = React.useCallback(
        (index: number) => {
            if (!timeline) {
                return;
            }
            timeline.controller.seek(index, performance.now());
        },
        [timeline]
    );

    const frameStatus = timeline
        ? `${timeline.controller.describeFrame(frameIndex)}${timeline.knownTimes ? '' : ' · frame durations not stored; playback uses 0.500 s steps'}`
        : '';
    const fallbackImage = fallback?.kind === 'image' ? fallback : undefined;
    const fallbackText =
        fallback && (fallback.kind === 'text' || fallback.kind === 'markdown' || fallback.kind === 'json') ? fallback.text : undefined;
    const titleText = title ?? figure.title ?? 'Plotly figure';
    const kindLabel = figure.is3d ? '3D Plotly figure' : hasFrames ? `Plotly animation · ${frames.length} frames` : 'Plotly figure';

    const hasProvider = sceneRegistry?.hasProvider;
    const mesh = React.useMemo(() => (hasProvider ? cadQueryMesh(figure) : undefined), [figure, hasProvider]);
    const renderBody = (openVisualizer?: () => void) => (
        <div
            className={[
                'nuke-notebook-plotly-host',
                compact ? 'compact' : '',
                maximized ? 'maximized' : '',
                activated ? 'activated' : 'poster-mode'
            ]
                .filter(Boolean)
                .join(' ')}
            ref={rootRef}
            data-plotly-host-phase={activated ? 'active' : 'poster'}
            data-plotly-host-status={status}
        >
            <header className="nuke-notebook-plotly-host-header">
                <div className="nuke-notebook-plotly-host-heading">
                    <span className="nuke-notebook-plotly-host-title">{titleText}</span>
                    <span className="nuke-notebook-plotly-host-kind">{kindLabel}</span>
                </div>
                <div className="nuke-notebook-plotly-host-actions" role="group" aria-label="Plotly view actions">
                    {openVisualizer && (
                        <PlotlyActionButton
                            label="View with Visualizer"
                            tooltip="Inspect the mesh here with Nuke Visualizer’s camera presets"
                            icon="codicon codicon-package"
                            onClick={openVisualizer}
                        />
                    )}
                    {requiresActivation && !activated && (
                        <PlotlyActionButton
                            label={figure.is3d ? 'Interact in 3D' : 'Interact'}
                            tooltip={
                                figure.is3d
                                    ? 'Create an interactive 3D scene only when you click'
                                    : 'Load local Plotly controls when you click'
                            }
                            icon={figure.is3d ? 'codicon codicon-globe' : 'codicon codicon-play'}
                            onClick={activate}
                        />
                    )}
                    {activated && (
                        <>
                            {!requiresActivation && (
                                <PlotlyActionButton
                                    label={wheelZoomEnabled ? 'Wheel zoom on' : 'Wheel zoom'}
                                    tooltip={
                                        wheelZoomEnabled
                                            ? 'Disable wheel zoom so page scrolling is not captured'
                                            : 'Enable mouse-wheel zoom inside this figure'
                                    }
                                    icon="codicon codicon-zoom-in"
                                    pressed={wheelZoomEnabled}
                                    onClick={() => setWheelZoomEnabled((value) => !value)}
                                />
                            )}
                            <PlotlyActionButton
                                label="Reset view"
                                tooltip="Reset zoom and camera"
                                icon="codicon codicon-screen-full"
                                onClick={() => apiRef.current?.reset()}
                            />
                            <PlotlyActionButton
                                label="Export PNG"
                                tooltip="Export the current figure as PNG"
                                icon="codicon codicon-save"
                                disabled={status !== 'ready'}
                                onClick={() => void exportPng()}
                            />
                            {requiresActivation && (
                                <PlotlyActionButton
                                    label="Return to poster"
                                    tooltip="Release interactive Plotly resources"
                                    icon="codicon codicon-close"
                                    onClick={returnToPoster}
                                />
                            )}
                            <PlotlyActionButton
                                label={maximized ? 'Exit full view' : 'Full view'}
                                tooltip={maximized ? 'Exit full view (Escape)' : 'Maximize the figure in NukeIDE'}
                                icon={maximized ? 'codicon codicon-screen-normal' : 'codicon codicon-screen-full'}
                                pressed={maximized}
                                onClick={toggleMaximized}
                            />
                        </>
                    )}
                    {onPin && (
                        <PlotlyActionButton
                            label={pinned ? 'Unpin result' : 'Pin'}
                            tooltip={pinned ? 'Unpin result' : 'Pin result'}
                            icon="codicon codicon-pin"
                            pressed={pinned}
                            onClick={onPin}
                        />
                    )}
                    {onShowInResults && (
                        <PlotlyActionButton
                            label="Show in Results"
                            tooltip="Show in Results"
                            icon="codicon codicon-nuke-notebook-results"
                            onClick={() => {
                                if (maximized) {
                                    maximizeTriggerRef.current = null;
                                    setMaximized(false);
                                }
                                onShowInResults();
                            }}
                        />
                    )}
                </div>
            </header>
            {activated ? (
                <>
                    <div className="nuke-notebook-plotly-host-stage">
                        <NotebookPlotlyView
                            figure={displayFigure}
                            identityKey={identityKey ?? `${revisionKey}:${hasFrames ? 'frames' : 'static'}`}
                            contentRevision={hasFrames ? `${displayFigure.revision}` : undefined}
                            height={height}
                            interactionMode={requiresActivation || hasFrames || wheelZoomEnabled}
                            onStatus={(nextStatus, detail) => {
                                setStatus(nextStatus);
                                setStatusDetail(detail);
                                if ((nextStatus === 'failed' || nextStatus === 'unsupported') && figure.is3d) {
                                    releaseSlot();
                                }
                            }}
                            onReady={(api) => {
                                apiRef.current = api;
                            }}
                            onNotice={(message, kind) => {
                                setLocalNotice(message);
                                onNoticeRef.current?.(message, kind);
                            }}
                        />
                    </div>
                    {hasFrames && timeline && (
                        <div className="nuke-notebook-plotly-playback" role="group" aria-label="Animation playback controls">
                            <Tooltip
                                content={
                                    reducedMotion
                                        ? 'Reduced motion is enabled; use Previous or Next to step frames.'
                                        : timeline.controller.state === 'playing'
                                          ? 'Pause'
                                          : 'Play'
                                }
                                position="top"
                            >
                                <button
                                    type="button"
                                    className="nuke-notebook-plotly-button nuke-notebook-plotly-primary"
                                    aria-label={timeline.controller.state === 'playing' ? 'Pause' : 'Play'}
                                    disabled={reducedMotion || status !== 'ready'}
                                    onClick={playToggle}
                                >
                                    <span
                                        className={`codicon ${timeline.controller.state === 'playing' ? 'codicon-debug-pause' : 'codicon-play'} nuke-notebook-plotly-action-icon`}
                                        aria-hidden="true"
                                    />
                                    <span>{timeline.controller.state === 'playing' ? 'Pause' : 'Play'}</span>
                                </button>
                            </Tooltip>
                            <Tooltip content="Previous frame" position="top">
                                <button
                                    type="button"
                                    className="nuke-notebook-plotly-button"
                                    aria-label="Previous frame"
                                    disabled={frameIndex <= 0}
                                    onClick={() => stepFrame(-1)}
                                >
                                    <span className="codicon codicon-chevron-left nuke-notebook-plotly-action-icon" aria-hidden="true" />
                                </button>
                            </Tooltip>
                            <Tooltip content="Next frame" position="top">
                                <button
                                    type="button"
                                    className="nuke-notebook-plotly-button"
                                    aria-label="Next frame"
                                    disabled={frameIndex >= frames.length - 1}
                                    onClick={() => stepFrame(1)}
                                >
                                    <span className="codicon codicon-chevron-right nuke-notebook-plotly-action-icon" aria-hidden="true" />
                                </button>
                            </Tooltip>
                            <input
                                type="range"
                                className="nuke-notebook-plotly-slider"
                                aria-label="Animation frame"
                                aria-valuetext={frameStatus}
                                min={0}
                                max={Math.max(0, frames.length - 1)}
                                step={1}
                                value={frameIndex}
                                onChange={(event) => seekFrame(Number(event.target.value))}
                            />
                            <label className="nuke-notebook-plotly-inline-field">
                                <span>Speed</span>
                                <select
                                    aria-label="Playback speed"
                                    value={String(timeline.controller.speed)}
                                    onChange={(event) => timeline.controller.setSpeed(Number(event.target.value) as AnimationSpeed)}
                                >
                                    <option value="0.5">0.5×</option>
                                    <option value="1">1×</option>
                                    <option value="2">2×</option>
                                </select>
                            </label>
                            <label className="nuke-notebook-plotly-checkbox">
                                <input
                                    type="checkbox"
                                    checked={timeline.controller.loop}
                                    onChange={(event) => timeline.controller.setLoop(event.target.checked)}
                                />
                                <span>Loop</span>
                            </label>
                            <button
                                type="button"
                                className="nuke-notebook-plotly-button"
                                onClick={() => {
                                    timeline.controller.pause();
                                    timeline.controller.seek(0, performance.now());
                                    setLocalNotice(undefined);
                                }}
                            >
                                Reset
                            </button>
                            <button type="button" className="nuke-notebook-plotly-button" onClick={() => void exportPng()}>
                                Save current frame
                            </button>
                        </div>
                    )}
                    {hasFrames && timeline && (
                        <p className="nuke-notebook-plotly-status" role="status">
                            {timeline.controller.state === 'playing'
                                ? 'Playing'
                                : timeline.controller.state === 'ended'
                                  ? 'Ended'
                                  : 'Paused'}{' '}
                            · {frameStatus}
                        </p>
                    )}
                    {reducedMotion && hasFrames && (
                        <p className="nuke-notebook-plotly-note" role="note">
                            Reduced motion is enabled. Playback is paused; use Previous and Next to step through exact frames.
                        </p>
                    )}
                    {(status === 'failed' || status === 'unsupported') && (
                        <div className="nuke-notebook-plotly-fallback" role="note">
                            <p>
                                {statusDetail ?? 'This figure cannot be rendered interactively in this host. Showing its saved fallback.'}
                            </p>
                            {fallbackImage ? (
                                <NotebookImageView
                                    image={fallbackImage}
                                    identityKey={`${revisionKey}:failure-poster`}
                                    title="Saved image"
                                    onNotice={onNotice}
                                />
                            ) : fallbackText ? (
                                <pre className="nuke-notebook-plotly-fallback-text">{fallbackText}</pre>
                            ) : (
                                <p>No saved image or text fallback is available for this figure.</p>
                            )}
                        </div>
                    )}
                </>
            ) : (
                <div className="nuke-notebook-plotly-poster">
                    {fallbackImage ? (
                        <NotebookImageView
                            image={fallbackImage}
                            identityKey={`${revisionKey}:poster`}
                            title="Saved image"
                            onNotice={onNotice}
                        />
                    ) : fallbackText ? (
                        <pre className="nuke-notebook-plotly-fallback-text">{fallbackText}</pre>
                    ) : (
                        <div className="nuke-notebook-plotly-poster-summary">
                            <p>
                                {figure.is3d
                                    ? 'This 3D Plotly figure opens only when you choose Interact in 3D.'
                                    : 'This animated Plotly figure opens only when you choose Interact.'}
                            </p>
                            <ul>
                                {figure.summaryLines.slice(0, 6).map((line) => (
                                    <li key={line}>{line}</li>
                                ))}
                            </ul>
                        </div>
                    )}
                </div>
            )}
            {localNotice && (
                <p className="nuke-notebook-plotly-note" role="status">
                    {localNotice}
                </p>
            )}
            {figure.warnings.length > 0 && (
                <p className="nuke-notebook-plotly-note" role="note">
                    {figure.warnings.join(' ')}
                </p>
            )}
            <details className="nuke-notebook-plotly-summary">
                <summary>Figure details and non-pointer inspection</summary>
                <ul>
                    {figure.summaryLines.map((line) => (
                        <li key={line}>{line}</li>
                    ))}
                </ul>
                {onCopyText && (
                    <button type="button" className="nuke-notebook-plotly-button" onClick={onCopyText}>
                        Copy text alternative
                    </button>
                )}
            </details>
        </div>
    );

    const isMaximized = maximized && typeof document !== 'undefined' && !!document.body;
    return (
        <>
            {isMaximized && <div aria-hidden="true" style={{ height: inlineHeight.current }} />}
            <div
                ref={isMaximized ? maximizedDialogRef : undefined}
                className={isMaximized ? 'nuke-notebook-plotly-maximized-backdrop' : 'nuke-notebook-plotly-host-frame'}
                {...(isMaximized ? { role: 'dialog', 'aria-modal': true, 'aria-label': `${titleText} full view` } : {})}
            >
                {mesh && !activated && !maximized ? (
                    <NotebookMeshView
                        mesh={mesh}
                        identityKey={revisionKey}
                        title="CadQuery · Visualizer"
                        registry={sceneRegistry}
                        ownerKey={sceneOwnerKey}
                        onNotice={onNotice}
                        filenameBase={filenameBase}
                        renderPoster={renderBody}
                    />
                ) : (
                    renderBody()
                )}
            </div>
        </>
    );
};

export default NotebookPlotlyHost;
