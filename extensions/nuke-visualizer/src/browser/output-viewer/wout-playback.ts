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
 * Pure monotonic-clock playback state machine for the VMEC equilibrium
 * viewer's spatial section sweep. No DOM, three.js, React or Theia imports so
 * the clock, announcements and controller stay fake-clock unit-testable.
 *
 * The sweep covers one field period, from step 0 through step N
 * (`stepCount = anglesPerPeriod`) inclusive: physical angle is
 * `k * 360 / (N * nfp)` degrees. One full pass lasts 6 seconds at 1x for the
 * existing 72-step sample count. Animation frames derive the displayed integer
 * step from monotonic elapsed time, so high display refresh rates do not
 * increase the number of distinct cuts.
 */

export const WOUT_PLAYBACK_DURATION_MS = 6000;
export const WOUT_PLAYBACK_SPEEDS = [0.5, 1, 2] as const;
export type WoutPlaybackSpeed = (typeof WOUT_PLAYBACK_SPEEDS)[number];

export interface WoutAngleAnnouncementSemantics {
    readonly role: 'status' | undefined;
    readonly ariaLive: 'polite' | 'off';
    readonly ariaAtomic: boolean;
}

/**
 * The visible angle readout stays in the DOM on every sweep step, but it is
 * only a live region while paused/manual so playback does not announce up to
 * 12 section changes per second.
 */
export function woutAngleAnnouncementSemantics(playing: boolean): WoutAngleAnnouncementSemantics {
    return playing ? { role: undefined, ariaLive: 'off', ariaAtomic: false } : { role: 'status', ariaLive: 'polite', ariaAtomic: true };
}

/** Pure shell-focus decision: pause unless the viewer is both active and current. */
export function shouldPauseWoutPlaybackForShellActivity(activeIsViewer: boolean, currentIsViewer: boolean): boolean {
    return !(activeIsViewer && currentIsViewer);
}

/** Pure document-visibility decision shared by the visibilitychange listener. */
export function shouldPauseWoutPlaybackForVisibility(hidden: boolean, visibilityState?: string): boolean {
    return hidden === true || visibilityState === 'hidden';
}

/** Pure WebGL context-loss decision shared by contextlost handlers. */
export function shouldPauseWoutPlaybackForContextLoss(eventType: string): boolean {
    return eventType === 'webglcontextlost';
}

/** Pure motion-preference change decision for reduced-motion listeners. */
export function woutPlaybackMotionPreferenceChanged(previousReduced: boolean, nextReduced: boolean): boolean {
    return previousReduced !== nextReduced;
}
export type WoutPlaybackPhase = 'idle' | 'playing' | 'endpoint-hold';
export type WoutPlaybackPauseReason =
    'user' | 'manual' | 'hidden' | 'inactive' | 'detach' | 'reload' | 'context-loss' | 'environment' | 'export' | 'motion' | 'dispose';
export type WoutPlaybackEventKind =
    'play' | 'pause' | 'speed' | 'loop' | 'reduced-motion' | 'reset' | 'step' | 'endpoint' | 'loop-restart' | 'manual-step';

export interface WoutPlaybackState {
    readonly stepCount: number;
    readonly nfp: number;
    readonly step: number;
    readonly playing: boolean;
    readonly phase: WoutPlaybackPhase;
    readonly speed: WoutPlaybackSpeed;
    readonly loop: boolean;
    readonly reducedMotion: boolean;
    readonly anchorStep: number;
    readonly anchorTimeMs: number;
    readonly holdStartMs: number | undefined;
}

export interface WoutPlaybackChange {
    readonly kind: WoutPlaybackEventKind;
    readonly state: WoutPlaybackState;
    readonly previousState: WoutPlaybackState;
    readonly stepChanged: boolean;
    readonly message?: string;
}

export interface WoutPlaybackTickResult {
    readonly state: WoutPlaybackState;
    readonly change?: WoutPlaybackChange;
}

export interface WoutPlaybackStateOptions {
    readonly stepCount: number;
    readonly nfp?: number;
    readonly step?: number;
    readonly speed?: WoutPlaybackSpeed;
    readonly loop?: boolean;
    readonly reducedMotion?: boolean;
    readonly anchorTimeMs?: number;
}

export interface WoutPlaybackResetOptions {
    readonly stepCount?: number;
    readonly nfp?: number;
    readonly step?: number;
    readonly speed?: WoutPlaybackSpeed;
    readonly loop?: boolean;
    readonly reducedMotion?: boolean;
}

export interface WoutPlaybackScheduler {
    requestAnimationFrame: (callback: (timestampMs: number) => void) => number;
    cancelAnimationFrame: (handle: number) => void;
    now: () => number;
}

export interface WoutPlaybackControllerOptions {
    readonly stepCount: number;
    readonly nfp?: number;
    readonly reducedMotion?: boolean;
    readonly scheduler?: WoutPlaybackScheduler;
    readonly onChange?: (change: WoutPlaybackChange) => void;
}

export interface WoutPlaybackController {
    getState: () => WoutPlaybackState;
    play: () => void;
    pause: (reason?: WoutPlaybackPauseReason) => void;
    setSpeed: (speed: WoutPlaybackSpeed) => void;
    setLoop: (loop: boolean) => void;
    setReducedMotion: (reducedMotion: boolean) => void;
    manualStep: (step: number) => void;
    manualStepBy: (delta: number) => void;
    syncStep: (step: number) => void;
    reset: (options?: WoutPlaybackResetOptions & { readonly silent?: boolean }) => void;
    isFrameScheduled: () => boolean;
    dispose: () => void;
}

const FRAME_EPSILON_MS = 1e-7;

function normalizeStepCount(value: number): number {
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function normalizeNfp(value: number | undefined): number {
    return value !== undefined && Number.isFinite(value) && value > 0 ? Math.floor(value) : 1;
}

function normalizeSpeed(value: number | undefined): WoutPlaybackSpeed {
    return value === 0.5 || value === 2 ? value : 1;
}

function normalizeStep(step: number, stepCount: number): number {
    if (!Number.isFinite(step)) {
        return step === Number.POSITIVE_INFINITY ? stepCount : 0;
    }
    return Math.min(stepCount, Math.max(0, Math.round(step)));
}

function formatPlaybackDegrees(state: Pick<WoutPlaybackState, 'step' | 'nfp' | 'stepCount'>): string {
    const rounded = Number(woutPlaybackAngleDegrees(state.step, state.nfp, state.stepCount).toFixed(2));
    const normalized = Object.is(rounded, -0) ? 0 : rounded;
    return String(normalized);
}

function makeResult(
    previous: WoutPlaybackState,
    next: WoutPlaybackState,
    kind: WoutPlaybackEventKind,
    message?: string
): WoutPlaybackTickResult {
    if (next === previous) {
        return { state: previous };
    }
    return {
        state: next,
        change: {
            kind,
            state: next,
            previousState: previous,
            stepChanged: next.step !== previous.step,
            ...(message !== undefined ? { message } : {})
        }
    };
}

/** Per-step duration in milliseconds for existing sample count and playback speed. */
export function woutPlaybackStepDurationMs(stepCount: number, speed: WoutPlaybackSpeed): number {
    const count = normalizeStepCount(stepCount);
    if (count <= 0) {
        return Number.POSITIVE_INFINITY;
    }
    return WOUT_PLAYBACK_DURATION_MS / count / normalizeSpeed(speed);
}

/**
 * Physical section angle in degrees for step k in [0, N]:
 * `k * 360 / (N * nfp)`. Contours repeat at N while the marker keeps the
 * actual endpoint azimuth (matching `woutPhysicalAzimuthDegrees`).
 */
export function woutPlaybackAngleDegrees(step: number, nfp: number, anglesPerPeriod: number): number {
    const count = normalizeStepCount(anglesPerPeriod);
    if (count <= 0) {
        return 0;
    }
    const fields = normalizeNfp(nfp);
    const clamped = Number.isFinite(step) ? Math.min(count, Math.max(0, step)) : 0;
    return (clamped * 360) / (count * fields);
}

export function woutPlaybackPeriodDegrees(nfp: number): number {
    return 360 / normalizeNfp(nfp);
}

export function createWoutPlaybackState(options: WoutPlaybackStateOptions): WoutPlaybackState {
    const stepCount = normalizeStepCount(options.stepCount);
    const step = normalizeStep(options.step ?? 0, stepCount);
    return {
        stepCount,
        nfp: normalizeNfp(options.nfp),
        step,
        playing: false,
        phase: 'idle',
        speed: normalizeSpeed(options.speed),
        loop: options.loop === true,
        reducedMotion: options.reducedMotion === true,
        anchorStep: step,
        anchorTimeMs: Number.isFinite(options.anchorTimeMs) ? (options.anchorTimeMs as number) : 0,
        holdStartMs: undefined
    };
}

export function resetWoutPlaybackState(state: WoutPlaybackState, options: WoutPlaybackResetOptions = {}): WoutPlaybackState {
    const stepCount = normalizeStepCount(options.stepCount ?? state.stepCount);
    const step = normalizeStep(options.step ?? 0, stepCount);
    return {
        stepCount,
        nfp: normalizeNfp(options.nfp ?? state.nfp),
        step,
        playing: false,
        phase: 'idle',
        speed: normalizeSpeed(options.speed ?? state.speed),
        loop: options.loop ?? state.loop,
        reducedMotion: options.reducedMotion ?? state.reducedMotion,
        anchorStep: step,
        anchorTimeMs: 0,
        holdStartMs: undefined
    };
}

/** Integer step implied by elapsed monotonic time from the current anchor. */
export function woutPlaybackDesiredStep(state: WoutPlaybackState, nowMs: number): number {
    if (state.phase !== 'playing' || state.stepCount <= 0 || !Number.isFinite(nowMs)) {
        return state.step;
    }
    const perStep = woutPlaybackStepDurationMs(state.stepCount, state.speed);
    if (!Number.isFinite(perStep) || perStep <= 0) {
        return state.step;
    }
    const elapsed = Math.max(0, nowMs - state.anchorTimeMs);
    const advanced = Math.floor((elapsed + FRAME_EPSILON_MS) / perStep);
    return normalizeStep(state.anchorStep + advanced, state.stepCount);
}

function pauseReasonPhrase(reason: WoutPlaybackPauseReason): string {
    switch (reason) {
        case 'manual':
            return ' for manual section stepping';
        case 'hidden':
            return ' because the view is hidden';
        case 'inactive':
            return ' because the editor is inactive';
        case 'detach':
            return ' because the view detached';
        case 'reload':
            return ' for reload';
        case 'context-loss':
            return ' because the graphics context was lost';
        case 'environment':
            return ' because the Python environment changed';
        case 'export':
            return ' for export';
        case 'motion':
            return ' because the motion preference changed';
        case 'dispose':
        case 'user':
        default:
            return '';
    }
}

/** Start or resume a sweep. Starting from the endpoint replays from zero. */
export function playWoutPlayback(state: WoutPlaybackState, nowMs: number): WoutPlaybackTickResult {
    if (state.playing || state.phase !== 'idle' || state.stepCount <= 0) {
        return { state };
    }
    const atEndpoint = state.step >= state.stepCount;
    const step = atEndpoint ? 0 : state.step;
    const anchorTimeMs = Number.isFinite(nowMs) ? nowMs : state.anchorTimeMs;
    const next: WoutPlaybackState = {
        ...state,
        step,
        playing: true,
        phase: 'playing',
        anchorStep: step,
        anchorTimeMs,
        holdStartMs: undefined
    };
    const angle = formatPlaybackDegrees(next);
    const verb = atEndpoint ? 'Replaying' : 'Playing';
    const motionNote = next.reducedMotion ? ' Explicit start with reduced motion preference.' : '';
    const message = `${verb} spatial section sweep at ${next.speed}× from section ${angle} degrees.${motionNote}`;
    return makeResult(state, next, 'play', message);
}

/** Freeze at the displayed step and clear any pending endpoint/loop hold. */
export function pauseWoutPlayback(state: WoutPlaybackState, reason: WoutPlaybackPauseReason = 'user'): WoutPlaybackTickResult {
    if (!state.playing && state.phase === 'idle') {
        return { state };
    }
    const next: WoutPlaybackState = {
        ...state,
        playing: false,
        phase: 'idle',
        anchorStep: state.step,
        holdStartMs: undefined
    };
    const message = `Sweep paused${pauseReasonPhrase(reason)} at section ${formatPlaybackDegrees(next)} degrees.`;
    return makeResult(state, next, 'pause', message);
}

/**
 * Change playback speed while preserving fractional sub-step progress:
 * the elapsed fraction `f` within the current step is carried into the new
 * speed as `f * newStepDuration`, so remaining time scales continuously.
 */
export function setWoutPlaybackSpeed(state: WoutPlaybackState, speed: WoutPlaybackSpeed, nowMs: number): WoutPlaybackTickResult {
    const nextSpeed = normalizeSpeed(speed);
    if (nextSpeed === state.speed) {
        return { state };
    }
    const now = Number.isFinite(nowMs) ? nowMs : state.anchorTimeMs;
    let next: WoutPlaybackState;
    if (state.phase === 'playing') {
        const oldDuration = woutPlaybackStepDurationMs(state.stepCount, state.speed);
        const newDuration = woutPlaybackStepDurationMs(state.stepCount, nextSpeed);
        const elapsedOld = Math.max(0, now - state.anchorTimeMs);
        const ratio = Number.isFinite(oldDuration) && oldDuration > 0 ? elapsedOld / oldDuration : 0;
        const whole = Math.floor(ratio + (Number.isFinite(oldDuration) && oldDuration > 0 ? FRAME_EPSILON_MS / oldDuration : 0));
        const rawFraction = Math.min(1, Math.max(0, ratio - whole));
        const fraction = rawFraction < 1e-12 ? 0 : rawFraction;
        const currentStep = normalizeStep(state.anchorStep + whole, state.stepCount);
        if (currentStep >= state.stepCount) {
            next = {
                ...state,
                speed: nextSpeed,
                step: state.stepCount,
                anchorStep: state.stepCount,
                anchorTimeMs: now
            };
        } else {
            const equivalentElapsed = fraction * newDuration;
            next = {
                ...state,
                speed: nextSpeed,
                step: currentStep,
                anchorStep: currentStep,
                anchorTimeMs: now - equivalentElapsed
            };
        }
    } else if (state.phase === 'endpoint-hold') {
        const oldDuration = woutPlaybackStepDurationMs(state.stepCount, state.speed);
        const newDuration = woutPlaybackStepDurationMs(state.stepCount, nextSpeed);
        const holdStart = state.holdStartMs ?? now;
        const fraction = Number.isFinite(oldDuration) && oldDuration > 0 ? Math.min(1, Math.max(0, (now - holdStart) / oldDuration)) : 1;
        next = {
            ...state,
            speed: nextSpeed,
            holdStartMs: Number.isFinite(newDuration) ? now - fraction * newDuration : now
        };
    } else {
        next = { ...state, speed: nextSpeed };
    }
    return makeResult(state, next, 'speed', `Sweep speed ${nextSpeed}×.`);
}

/** Toggle loop mode; turning loop off while holding the endpoint stops there. */
export function setWoutPlaybackLoop(state: WoutPlaybackState, loop: boolean): WoutPlaybackTickResult {
    const nextLoop = loop === true;
    if (nextLoop === state.loop) {
        return { state };
    }
    if (!nextLoop && state.phase === 'endpoint-hold') {
        const next: WoutPlaybackState = {
            ...state,
            loop: false,
            playing: false,
            phase: 'idle',
            anchorStep: state.step,
            holdStartMs: undefined
        };
        return makeResult(state, next, 'loop', `Loop off: sweep stopped at section ${formatPlaybackDegrees(next)} degrees.`);
    }
    const next: WoutPlaybackState = { ...state, loop: nextLoop };
    return makeResult(state, next, 'loop', nextLoop ? 'Loop on: endpoint holds one step then returns to zero.' : 'Loop off.');
}

/**
 * Update the reduced-motion preference. A preference change pauses active
 * playback and announces it; playback never starts automatically.
 */
export function setWoutPlaybackReducedMotion(state: WoutPlaybackState, reducedMotion: boolean): WoutPlaybackTickResult {
    const nextReduced = reducedMotion === true;
    if (nextReduced === state.reducedMotion) {
        return { state };
    }
    const wasPlaying = state.playing;
    let next: WoutPlaybackState = { ...state, reducedMotion: nextReduced };
    let message: string;
    if (nextReduced) {
        if (wasPlaying) {
            next = {
                ...next,
                playing: false,
                phase: 'idle',
                anchorStep: state.step,
                holdStartMs: undefined
            };
            message = `Reduced motion preference on: sweep paused at section ${formatPlaybackDegrees(next)} degrees.`;
        } else {
            message = 'Reduced motion preference on: manual stepping available; use Play for an explicit sweep.';
        }
    } else if (wasPlaying) {
        next = {
            ...next,
            playing: false,
            phase: 'idle',
            anchorStep: state.step,
            holdStartMs: undefined
        };
        message = `Motion preference changed: sweep paused at section ${formatPlaybackDegrees(next)} degrees.`;
    } else {
        message = 'Reduced motion preference off.';
    }
    return makeResult(state, next, 'reduced-motion', message);
}

/** Manual step always pauses active playback before changing the displayed step. */
export function manualWoutPlaybackStep(state: WoutPlaybackState, step: number): WoutPlaybackTickResult {
    const clamped = normalizeStep(step, state.stepCount);
    const wasPlaying = state.playing;
    if (wasPlaying) {
        const paused = pauseWoutPlayback(state, 'manual');
        const next: WoutPlaybackState = {
            ...paused.state,
            step: clamped,
            anchorStep: clamped,
            holdStartMs: undefined
        };
        return {
            state: next,
            change: {
                kind: 'manual-step',
                state: next,
                previousState: state,
                stepChanged: next.step !== state.step,
                ...(paused.change?.message !== undefined ? { message: paused.change.message } : {})
            }
        };
    }
    if (clamped === state.step) {
        return { state };
    }
    const next: WoutPlaybackState = { ...state, step: clamped, anchorStep: clamped };
    return makeResult(state, next, 'manual-step');
}

/** Keep the state step synchronized with a step applied by the widget. */
export function syncWoutPlaybackStep(state: WoutPlaybackState, step: number, nowMs: number = state.anchorTimeMs): WoutPlaybackState {
    const clamped = normalizeStep(step, state.stepCount);
    if (clamped === state.step) {
        return state;
    }
    if (state.phase === 'playing') {
        return { ...state, step: clamped, anchorStep: clamped, anchorTimeMs: nowMs };
    }
    return { ...state, step: clamped, anchorStep: clamped };
}

/**
 * Advance one animation frame. Delayed frames coalesce to their current
 * integer step; the final endpoint is always delivered before stopping or,
 * in loop mode, before the one-step endpoint hold returns to zero.
 */
export function tickWoutPlayback(state: WoutPlaybackState, nowMs: number): WoutPlaybackTickResult {
    if (!state.playing || state.stepCount <= 0 || !Number.isFinite(nowMs)) {
        return { state };
    }
    const perStep = woutPlaybackStepDurationMs(state.stepCount, state.speed);
    if (!Number.isFinite(perStep) || perStep <= 0) {
        return { state };
    }
    if (state.phase === 'playing') {
        const desired = woutPlaybackDesiredStep(state, nowMs);
        if (desired < state.stepCount) {
            if (desired === state.step) {
                return { state };
            }
            return makeResult(state, { ...state, step: desired }, 'step');
        }
        // Clamp to the final endpoint even after a late coalesced frame.
        if (state.loop) {
            const next: WoutPlaybackState = {
                ...state,
                step: state.stepCount,
                phase: 'endpoint-hold',
                anchorStep: state.stepCount,
                holdStartMs: nowMs
            };
            return makeResult(
                state,
                next,
                'endpoint',
                `Reached end of field period at section ${formatPlaybackDegrees(next)} degrees; holding one step then returning to zero.`
            );
        }
        const next: WoutPlaybackState = {
            ...state,
            step: state.stepCount,
            playing: false,
            phase: 'idle',
            anchorStep: state.stepCount,
            holdStartMs: undefined
        };
        return makeResult(
            state,
            next,
            'endpoint',
            `Reached end of field period at section ${formatPlaybackDegrees(next)} degrees; sweep complete.`
        );
    }
    if (state.phase === 'endpoint-hold') {
        const holdStart = state.holdStartMs ?? state.anchorTimeMs;
        if (!(nowMs - holdStart + FRAME_EPSILON_MS >= perStep)) {
            return { state };
        }
        const next: WoutPlaybackState = {
            ...state,
            step: 0,
            phase: 'playing',
            anchorStep: 0,
            anchorTimeMs: nowMs,
            holdStartMs: undefined
        };
        return makeResult(state, next, 'loop-restart', `Loop restarted at section ${formatPlaybackDegrees(next)} degrees.`);
    }
    return { state };
}

function defaultScheduler(): WoutPlaybackScheduler {
    return {
        requestAnimationFrame: (callback) => {
            if (typeof globalThis.requestAnimationFrame === 'function') {
                return globalThis.requestAnimationFrame(callback);
            }
            return 0;
        },
        cancelAnimationFrame: (handle) => {
            if (typeof globalThis.cancelAnimationFrame === 'function') {
                globalThis.cancelAnimationFrame(handle);
            }
        },
        now: () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now())
    };
}

/**
 * Per-editor playback controller: holds at most one animation-frame request,
 * cancels on pause/dispose, ignores stale callbacks, and emits only state or
 * integer-step changes (never every repaint frame).
 */
export function createWoutPlaybackController(options: WoutPlaybackControllerOptions): WoutPlaybackController {
    const scheduler = options.scheduler ?? defaultScheduler();
    let state = createWoutPlaybackState({
        stepCount: options.stepCount,
        nfp: options.nfp,
        reducedMotion: options.reducedMotion
    });
    let disposed = false;
    let frameHandle: number | undefined;
    let frameToken = 0;

    const emit = (change: WoutPlaybackChange | undefined): void => {
        if (!disposed && change && options.onChange) {
            try {
                options.onChange(change);
            } catch {
                // A failing consumer listener must never leave playback active
                // without its animation frame scheduled.
            }
        }
    };

    const cancelFrame = (): void => {
        frameToken++;
        if (frameHandle !== undefined) {
            const handle = frameHandle;
            frameHandle = undefined;
            scheduler.cancelAnimationFrame(handle);
        }
    };

    const scheduleFrame = (): void => {
        if (disposed || frameHandle !== undefined || !state.playing) {
            return;
        }
        const token = ++frameToken;
        let initialized = false;
        let handle = -1;
        handle = scheduler.requestAnimationFrame((timestampMs) => {
            if (!initialized || disposed || frameHandle !== handle || token !== frameToken) {
                return;
            }
            frameHandle = undefined;
            if (!state.playing) {
                return;
            }
            const result = tickWoutPlayback(state, timestampMs);
            state = result.state;
            emit(result.change);
            if (!disposed && state.playing) {
                scheduleFrame();
            }
        });
        initialized = true;
        frameHandle = handle;
    };

    const applyResult = (result: WoutPlaybackTickResult, keepScheduled = false): void => {
        if (result.state !== state) {
            state = result.state;
        }
        if (!keepScheduled && !state.playing) {
            cancelFrame();
        }
        emit(result.change);
    };

    return {
        getState: () => state,
        play: () => {
            if (disposed) {
                return;
            }
            const result = playWoutPlayback(state, scheduler.now());
            applyResult(result);
            if (!disposed && state.playing) {
                scheduleFrame();
            }
        },
        pause: (reason = 'user') => {
            if (disposed) {
                return;
            }
            const result = pauseWoutPlayback(state, reason);
            applyResult(result);
            if (!state.playing) {
                cancelFrame();
            }
        },
        setSpeed: (speed) => {
            if (disposed) {
                return;
            }
            const result = setWoutPlaybackSpeed(state, speed, scheduler.now());
            applyResult(result);
            if (state.playing) {
                scheduleFrame();
            }
        },
        setLoop: (loop) => {
            if (disposed) {
                return;
            }
            const result = setWoutPlaybackLoop(state, loop);
            applyResult(result);
            if (state.playing) {
                scheduleFrame();
            }
        },
        setReducedMotion: (reducedMotion) => {
            if (disposed) {
                return;
            }
            const result = setWoutPlaybackReducedMotion(state, reducedMotion);
            applyResult(result);
            if (state.playing) {
                scheduleFrame();
            }
        },
        manualStep: (step) => {
            if (disposed) {
                return;
            }
            const result = manualWoutPlaybackStep(state, step);
            applyResult(result);
            if (!state.playing) {
                cancelFrame();
            }
        },
        manualStepBy: (delta) => {
            if (disposed) {
                return;
            }
            const result = manualWoutPlaybackStep(state, state.step + delta);
            applyResult(result);
            if (!state.playing) {
                cancelFrame();
            }
        },
        syncStep: (step) => {
            if (disposed) {
                return;
            }
            state = syncWoutPlaybackStep(state, step, scheduler.now());
        },
        reset: (resetOptions) => {
            if (disposed) {
                return;
            }
            const previous = state;
            const next = resetWoutPlaybackState(state, resetOptions);
            cancelFrame();
            state = next;
            if (!resetOptions?.silent) {
                emit({
                    kind: 'reset',
                    state: next,
                    previousState: previous,
                    stepChanged: next.step !== previous.step
                });
            }
        },
        isFrameScheduled: () => frameHandle !== undefined,
        dispose: () => {
            if (disposed) {
                return;
            }
            disposed = true;
            cancelFrame();
            state = {
                ...state,
                playing: false,
                phase: 'idle',
                anchorStep: state.step,
                holdStartMs: undefined
            };
        }
    };
}
