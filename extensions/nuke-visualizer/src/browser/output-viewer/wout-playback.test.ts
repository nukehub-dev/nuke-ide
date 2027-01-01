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
import type { WoutSnapshot } from '../../common/wout-protocol';
import {
    createWoutPlaybackController,
    createWoutPlaybackState,
    manualWoutPlaybackStep,
    pauseWoutPlayback,
    playWoutPlayback,
    resetWoutPlaybackState,
    setWoutPlaybackLoop,
    setWoutPlaybackReducedMotion,
    setWoutPlaybackSpeed,
    shouldPauseWoutPlaybackForContextLoss,
    shouldPauseWoutPlaybackForShellActivity,
    shouldPauseWoutPlaybackForVisibility,
    tickWoutPlayback,
    woutAngleAnnouncementSemantics,
    woutPlaybackAngleDegrees,
    woutPlaybackMotionPreferenceChanged,
    woutPlaybackStepDurationMs,
    type WoutPlaybackChange,
    type WoutPlaybackController,
    type WoutPlaybackScheduler,
    type WoutPlaybackSpeed
} from './wout-playback';
import { sampleWoutSection, woutAngleDegrees, woutPhysicalAzimuthDegrees } from './wout-viewer-model';

class FakeScheduler implements WoutPlaybackScheduler {
    nowMs = 0;
    nextHandle = 1;
    requested = 0;
    cancelled = 0;
    readonly pending = new Map<number, (timestampMs: number) => void>();

    now = (): number => this.nowMs;

    requestAnimationFrame = (callback: (timestampMs: number) => void): number => {
        const handle = this.nextHandle++;
        this.requested++;
        this.pending.set(handle, callback);
        return handle;
    };

    cancelAnimationFrame = (handle: number): void => {
        this.cancelled++;
        this.pending.delete(handle);
    };

    frame(timestampMs: number = this.nowMs): void {
        this.nowMs = timestampMs;
        const callbacks = [...this.pending.values()];
        this.pending.clear();
        for (const callback of callbacks) {
            callback(timestampMs);
        }
    }

    pendingCount(): number {
        return this.pending.size;
    }
}

function setup(
    overrides: {
        readonly stepCount?: number;
        readonly nfp?: number;
        readonly reducedMotion?: boolean;
        readonly loop?: boolean;
        readonly speed?: WoutPlaybackSpeed;
    } = {}
): { readonly scheduler: FakeScheduler; readonly controller: WoutPlaybackController; readonly changes: WoutPlaybackChange[] } {
    const scheduler = new FakeScheduler();
    const changes: WoutPlaybackChange[] = [];
    const controller = createWoutPlaybackController({
        stepCount: overrides.stepCount ?? 72,
        nfp: overrides.nfp ?? 5,
        reducedMotion: overrides.reducedMotion,
        scheduler,
        onChange: (change) => changes.push(change)
    });
    if (overrides.loop !== undefined) {
        controller.setLoop(overrides.loop);
        changes.length = 0;
    }
    if (overrides.speed !== undefined) {
        controller.setSpeed(overrides.speed);
        changes.length = 0;
    }
    return { scheduler, controller, changes };
}

function syntheticPeriodSnapshot(): WoutSnapshot {
    const anglesPerPeriod = 72;
    const thetaCount = 2;
    const levels = [
        { index: 1, s: 0.5 },
        { index: 2, s: 1 }
    ];
    const rz: number[] = [];
    for (let angle = 0; angle < anglesPerPeriod; angle++) {
        for (let theta = 0; theta < thetaCount; theta++) {
            for (let level = 0; level < levels.length; level++) {
                rz.push(5 + angle * 0.01 + theta * 0.1 + level, -0.5 + angle * 0.005 + theta * 0.02 + level * 0.1);
            }
        }
    }
    return {
        version: 1,
        vtkPath: '/private/nuke-visualizer/wout/derivative.vtp',
        nfp: 3,
        ns: 4,
        periodDeg: 120,
        ierFlag: 0,
        levels,
        anglesPerPeriod,
        thetaCount,
        rz,
        profiles: { s: [0, 1 / 3, 2 / 3, 1] },
        warnings: []
    };
}

describe('WOUT playback angle and timing helpers', () => {
    it('computes 6 s per 72-step pass at 1x and scales with speed', () => {
        const step = woutPlaybackStepDurationMs(72, 1);
        expect(step).toBeCloseTo(6000 / 72, 12);
        expect(step * 72).toBeCloseTo(6000, 9);
        expect(woutPlaybackStepDurationMs(72, 0.5) * 72).toBeCloseTo(12000, 9);
        expect(woutPlaybackStepDurationMs(72, 2) * 72).toBeCloseTo(3000, 9);
    });

    it('uses physical angle k * 360 / (N * nfp) for nfp=5 and nfp=3', () => {
        expect([0, 18, 36, 72].map((step) => woutPlaybackAngleDegrees(step, 5, 72))).toEqual([0, 18, 36, 72]);
        expect([0, 18, 36, 72].map((step) => woutPlaybackAngleDegrees(step, 3, 72))).toEqual([0, 30, 60, 120]);
        for (const nfp of [5, 3]) {
            const periodDeg = 360 / nfp;
            for (let step = 0; step <= 72; step++) {
                expect(woutPlaybackAngleDegrees(step, nfp, 72)).toBeCloseTo(woutAngleDegrees(step, periodDeg, 72), 12);
                expect(woutPlaybackAngleDegrees(step, nfp, 72)).toBeCloseTo(woutPhysicalAzimuthDegrees(step, periodDeg, 72), 12);
            }
        }
        expect(woutPlaybackAngleDegrees(72, 5, 72)).toBeCloseTo(72, 12);
        expect(woutPlaybackAngleDegrees(72, 3, 72)).toBeCloseTo(120, 12);
    });

    it('repeats contours at N while the marker stays at the actual endpoint azimuth', () => {
        const snapshot = syntheticPeriodSnapshot();
        const start = sampleWoutSection(snapshot, 0);
        const end = sampleWoutSection(snapshot, snapshot.anglesPerPeriod);
        expect(end.step).toBe(72);
        expect(end.angleIndex).toBe(0);
        expect(end.angleDegrees).toBeCloseTo(120, 12);
        expect(end.physicalAzimuthDegrees).toBeCloseTo(120, 12);
        expect(end.levels.map((level) => level.points)).toEqual(start.levels.map((level) => level.points));
        expect(woutPlaybackAngleDegrees(end.step, snapshot.nfp, snapshot.anglesPerPeriod)).toBeCloseTo(end.physicalAzimuthDegrees, 12);
    });

    it('keeps pure state transitions immutable and defaults to paused one-pass 1x', () => {
        const state = createWoutPlaybackState({ stepCount: 4, nfp: 3 });
        expect(state).toMatchObject({ step: 0, playing: false, phase: 'idle', speed: 1, loop: false, reducedMotion: false });
        const stepped = manualWoutPlaybackStep(state, 2);
        expect(stepped.state.step).toBe(2);
        expect(state.step).toBe(0);
        expect(stepped.change?.kind).toBe('manual-step');
        const reset = resetWoutPlaybackState(stepped.state, { step: 0, stepCount: 4, nfp: 3 });
        expect(reset).toMatchObject({ step: 0, playing: false, phase: 'idle' });
        expect(playWoutPlayback(reset, 100).state).toMatchObject({ playing: true, phase: 'playing', anchorStep: 0 });
        expect(pauseWoutPlayback(playWoutPlayback(reset, 100).state, 'user').state.playing).toBe(false);
    });
});

describe('WOUT playback controller with fake clock', () => {
    it('advances by integer steps from monotonic time and coalesces late frames', () => {
        const { scheduler, controller, changes } = setup();
        expect(controller.getState().playing).toBe(false);
        expect(controller.isFrameScheduled()).toBe(false);
        expect(scheduler.requested).toBe(0);

        controller.play();
        expect(controller.getState().playing).toBe(true);
        expect(scheduler.requested).toBe(1);
        expect(scheduler.pendingCount()).toBe(1);

        const step = woutPlaybackStepDurationMs(72, 1);
        scheduler.frame(step * 2 + 1);
        expect(controller.getState().step).toBe(2);
        expect(changes.filter((change) => change.kind === 'step')).toHaveLength(1);
        expect(changes.at(-1)?.stepChanged).toBe(true);
        expect(scheduler.pendingCount()).toBe(1);

        // A late frame jumps directly to the elapsed step; no intermediate frames are emitted.
        changes.length = 0;
        scheduler.frame(500);
        expect(controller.getState().step).toBe(Math.floor(500 / step));
        expect(changes).toHaveLength(1);
        expect(changes[0]?.previousState.step).toBe(2);
        expect(changes[0]?.kind).toBe('step');

        // Duplicate timestamp/frame inside the same step is ignored.
        changes.length = 0;
        const before = controller.getState();
        scheduler.frame(500);
        expect(controller.getState()).toBe(before);
        expect(changes).toHaveLength(0);
        expect(scheduler.pendingCount()).toBe(1);
    });

    it('uses the existing sample count at high display refresh rates', () => {
        const { scheduler, controller, changes } = setup();
        controller.play();
        const emittedSteps: number[] = [];
        for (let timestamp = 16; timestamp < 1000; timestamp += 16) {
            scheduler.frame(timestamp);
        }
        scheduler.frame(1000);
        const finalState = controller.getState();
        expect(finalState.step).toBe(Math.floor(1000 / woutPlaybackStepDurationMs(72, 1)));
        expect(finalState.step).toBe(12);
        for (const change of changes) {
            if (change.kind === 'step' && change.stepChanged) {
                emittedSteps.push(change.state.step);
            }
        }
        expect(emittedSteps.length).toBeLessThanOrEqual(12);
        expect(new Set(emittedSteps).size).toBe(emittedSteps.length);
        expect(new Set(emittedSteps)).toEqual(new Set(Array.from({ length: 12 }, (_value, index) => index + 1)));
        expect(scheduler.pendingCount()).toBe(1);
    });

    it('starts at step 71 without skipping the final endpoint', () => {
        const { scheduler, controller, changes } = setup();
        controller.manualStep(71);
        changes.length = 0;
        scheduler.nowMs = 0;
        controller.play();
        const step = woutPlaybackStepDurationMs(72, 1);
        scheduler.frame(step - 0.01);
        expect(controller.getState().step).toBe(71);
        expect(controller.getState().playing).toBe(true);
        scheduler.frame(step);
        expect(controller.getState()).toMatchObject({ step: 72, playing: false, phase: 'idle' });
        expect(scheduler.pendingCount()).toBe(0);
        expect(changes.at(-1)?.kind).toBe('endpoint');
        expect(changes.at(-1)?.stepChanged).toBe(true);
        expect(changes.at(-1)?.message).toMatch(/72 degrees.*complete/i);

        // A heavily delayed frame still delivers step 72 rather than skipping it.
        const delayed = setup();
        delayed.controller.manualStep(71);
        delayed.changes.length = 0;
        delayed.controller.play();
        delayed.scheduler.frame(5000);
        expect(delayed.controller.getState()).toMatchObject({ step: 72, playing: false, phase: 'idle' });
        expect(delayed.changes.at(-1)?.kind).toBe('endpoint');
    });

    it('stops single-pass at the endpoint and replays from zero when played again', () => {
        const { scheduler, controller, changes } = setup({ stepCount: 4 });
        const step = woutPlaybackStepDurationMs(4, 1);
        controller.play();
        scheduler.frame(step * 4);
        expect(controller.getState()).toMatchObject({ step: 4, playing: false, phase: 'idle' });
        expect(changes.at(-1)?.kind).toBe('endpoint');
        expect(scheduler.pendingCount()).toBe(0);

        scheduler.nowMs = 100000;
        controller.play();
        expect(controller.getState()).toMatchObject({ step: 0, playing: true, phase: 'playing' });
        expect(changes.at(-1)?.kind).toBe('play');
        expect(changes.at(-1)?.stepChanged).toBe(true);
        expect(changes.at(-1)?.message).toMatch(/Replaying/i);
        expect(scheduler.pendingCount()).toBe(1);
        scheduler.frame(100000 + step);
        expect(controller.getState().step).toBe(1);
    });

    it('resumes from the current step after pause and discards paused elapsed time', () => {
        const { scheduler, controller, changes } = setup();
        const step = woutPlaybackStepDurationMs(72, 1);
        controller.play();
        scheduler.frame(step * 2.2);
        expect(controller.getState().step).toBe(2);
        controller.pause('user');
        expect(controller.getState()).toMatchObject({ step: 2, playing: false, phase: 'idle' });
        expect(scheduler.pendingCount()).toBe(0);
        expect(changes.at(-1)?.message).toMatch(/paused at section/i);
        expect(changes.at(-1)?.message).toMatch(/degrees/i);

        scheduler.nowMs = 100000;
        controller.play();
        expect(controller.getState()).toMatchObject({ step: 2, playing: true, anchorStep: 2, anchorTimeMs: 100000 });
        scheduler.frame(100000 + step - 0.01);
        expect(controller.getState().step).toBe(2);
        scheduler.frame(100000 + step);
        expect(controller.getState().step).toBe(3);
    });

    it('rebases elapsed time on 0.5x/1x/2x speed changes without jumping steps', () => {
        const { scheduler, controller, changes } = setup();
        const step = woutPlaybackStepDurationMs(72, 1);
        controller.play();
        scheduler.frame(step);
        expect(controller.getState().step).toBe(1);

        scheduler.nowMs = step;
        controller.setSpeed(2);
        expect(controller.getState()).toMatchObject({ speed: 2, step: 1, anchorStep: 1, anchorTimeMs: step });
        expect(changes.at(-1)?.message).toBe('Sweep speed 2×.');
        scheduler.frame(step + step / 2 - 0.01);
        expect(controller.getState().step).toBe(1);
        scheduler.frame(step + step / 2);
        expect(controller.getState().step).toBe(2);

        const at = step + step / 2;
        scheduler.nowMs = at;
        controller.setSpeed(0.5);
        expect(controller.getState()).toMatchObject({ speed: 0.5, step: 2, anchorStep: 2, anchorTimeMs: at });
        scheduler.frame(at + step * 2 - 0.01);
        expect(controller.getState().step).toBe(2);
        scheduler.frame(at + step * 2);
        expect(controller.getState().step).toBe(3);

        // Fractional progress is preserved across speed changes.
        const mid = setup();
        mid.controller.play();
        mid.scheduler.nowMs = step * 0.8;
        mid.controller.setSpeed(2);
        // 1x -> 2x at f=0.8: new step duration 0.5*step, equivalent elapsed 0.4*step,
        // remaining 0.1*step (0.2 of a new-speed step) instead of restarting the step.
        expect(mid.controller.getState()).toMatchObject({ step: 0, anchorStep: 0 });
        expect(mid.controller.getState().anchorTimeMs).toBeCloseTo(step * 0.8 - 0.8 * (step / 2), 9);
        mid.scheduler.frame(step * 0.8 + 0.1 * step - 0.01);
        expect(mid.controller.getState().step).toBe(0);
        mid.scheduler.frame(step * 0.8 + 0.1 * step);
        expect(mid.controller.getState().step).toBe(1);

        const fractional = setup();
        fractional.controller.play();
        fractional.scheduler.nowMs = step * 0.9;
        fractional.controller.setSpeed(0.5);
        // f=0.9 at 1x -> 0.5x: new step duration 2*step, equivalent elapsed 1.8*step,
        // so the next step completes after 0.2 old step (0.1 new-speed step) durations.
        expect(fractional.controller.getState()).toMatchObject({ speed: 0.5, step: 0, anchorStep: 0 });
        expect(fractional.controller.getState().anchorTimeMs).toBeCloseTo(step * 0.9 - 0.9 * step * 2, 9);
        fractional.scheduler.frame(step * 0.9 + 0.2 * step - 0.01);
        expect(fractional.controller.getState().step).toBe(0);
        fractional.scheduler.frame(step * 0.9 + 0.2 * step);
        expect(fractional.controller.getState().step).toBe(1);
    });

    it('announces loop restart so stale endpoint-hold text is replaced', () => {
        const { scheduler, controller, changes } = setup({ stepCount: 4, loop: true });
        const step = woutPlaybackStepDurationMs(4, 1);
        controller.play();
        scheduler.frame(step * 4);
        expect(changes.at(-1)?.message).toMatch(/holding one step/i);
        scheduler.frame(step * 4 + step);
        expect(controller.getState()).toMatchObject({ step: 0, phase: 'playing' });
        expect(changes.at(-1)?.kind).toBe('loop-restart');
        expect(changes.at(-1)?.message).toBe('Loop restarted at section 0 degrees.');
    });

    it('keeps scheduling the next frame when an onChange listener throws', () => {
        const scheduler = new FakeScheduler();
        let calls = 0;
        const controller = createWoutPlaybackController({
            stepCount: 72,
            nfp: 5,
            scheduler,
            onChange: () => {
                calls++;
                throw new Error('listener failed');
            }
        });
        const step = woutPlaybackStepDurationMs(72, 1);
        controller.play();
        expect(calls).toBeGreaterThanOrEqual(1);
        expect(controller.getState().playing).toBe(true);
        expect(scheduler.pendingCount()).toBe(1);
        scheduler.frame(step);
        expect(controller.getState().step).toBe(1);
        expect(scheduler.pendingCount()).toBe(1);
        scheduler.frame(step * 2);
        expect(controller.getState().step).toBe(2);
        expect(scheduler.pendingCount()).toBe(1);
        controller.pause('user');
        expect(controller.getState().playing).toBe(false);
        expect(scheduler.pendingCount()).toBe(0);
    });

    it('exposes pure shell, visibility, context-loss, motion and live-region decisions', () => {
        expect(woutAngleAnnouncementSemantics(false)).toEqual({ role: 'status', ariaLive: 'polite', ariaAtomic: true });
        expect(woutAngleAnnouncementSemantics(true)).toEqual({ role: undefined, ariaLive: 'off', ariaAtomic: false });

        expect(shouldPauseWoutPlaybackForShellActivity(true, true)).toBe(false);
        expect(shouldPauseWoutPlaybackForShellActivity(false, true)).toBe(true);
        expect(shouldPauseWoutPlaybackForShellActivity(true, false)).toBe(true);
        expect(shouldPauseWoutPlaybackForShellActivity(false, false)).toBe(true);

        expect(shouldPauseWoutPlaybackForVisibility(true)).toBe(true);
        expect(shouldPauseWoutPlaybackForVisibility(false, 'hidden')).toBe(true);
        expect(shouldPauseWoutPlaybackForVisibility(false, 'visible')).toBe(false);
        expect(shouldPauseWoutPlaybackForVisibility(false, undefined)).toBe(false);

        expect(shouldPauseWoutPlaybackForContextLoss('webglcontextlost')).toBe(true);
        expect(shouldPauseWoutPlaybackForContextLoss('webglcontextrestored')).toBe(false);

        expect(woutPlaybackMotionPreferenceChanged(false, true)).toBe(true);
        expect(woutPlaybackMotionPreferenceChanged(true, true)).toBe(false);
        expect(woutPlaybackMotionPreferenceChanged(true, false)).toBe(true);
    });

    it('holds the loop endpoint for one step, then returns to zero and continues', () => {
        const { scheduler, controller, changes } = setup({ stepCount: 4, loop: true });
        const step = woutPlaybackStepDurationMs(4, 1);
        controller.play();
        scheduler.frame(step * 4);
        expect(controller.getState()).toMatchObject({ step: 4, playing: true, phase: 'endpoint-hold' });
        expect(changes.at(-1)?.kind).toBe('endpoint');
        expect(changes.at(-1)?.message).toMatch(/holding one step/i);
        expect(scheduler.pendingCount()).toBe(1);

        changes.length = 0;
        scheduler.frame(step * 4 + step - 0.01);
        expect(controller.getState()).toMatchObject({ step: 4, phase: 'endpoint-hold', playing: true });
        expect(changes).toHaveLength(0);
        expect(scheduler.pendingCount()).toBe(1);

        scheduler.frame(step * 4 + step);
        expect(controller.getState()).toMatchObject({ step: 0, playing: true, phase: 'playing', anchorStep: 0 });
        expect(changes.at(-1)?.kind).toBe('loop-restart');
        expect(changes.at(-1)?.stepChanged).toBe(true);
        expect(changes.at(-1)?.message).toBe('Loop restarted at section 0 degrees.');
        scheduler.frame(step * 4 + step + step - 0.01);
        expect(controller.getState().step).toBe(0);
        scheduler.frame(step * 4 + step + step);
        expect(controller.getState().step).toBe(1);

        // Turning loop off while holding stops at the endpoint.
        const held = setup({ stepCount: 4, loop: true });
        held.controller.play();
        held.scheduler.frame(step * 4);
        expect(held.controller.getState().phase).toBe('endpoint-hold');
        held.controller.setLoop(false);
        expect(held.controller.getState()).toMatchObject({ step: 4, playing: false, phase: 'idle', loop: false });
        expect(held.scheduler.pendingCount()).toBe(0);
        expect(held.changes.at(-1)?.kind).toBe('loop');
    });

    it('does not skip the loop endpoint on a heavily delayed frame', () => {
        const { scheduler, controller, changes } = setup({ stepCount: 4, loop: true });
        controller.play();
        scheduler.frame(100000);
        expect(controller.getState()).toMatchObject({ step: 4, playing: true, phase: 'endpoint-hold' });
        expect(changes.at(-1)?.kind).toBe('endpoint');
        expect(changes.filter((change) => change.state.step === 0 && change.previousState.step === 4)).toHaveLength(0);
        scheduler.frame(100000 + woutPlaybackStepDurationMs(4, 1));
        expect(controller.getState()).toMatchObject({ step: 0, phase: 'playing' });
    });

    it('pauses first on manual stepping and stays paused for held keyboard steps', () => {
        const { scheduler, controller, changes } = setup();
        const step = woutPlaybackStepDurationMs(72, 1);
        controller.play();
        scheduler.frame(step * 2);
        expect(controller.getState().step).toBe(2);
        expect(scheduler.pendingCount()).toBe(1);

        controller.manualStep(10);
        expect(controller.getState()).toMatchObject({ step: 10, playing: false, phase: 'idle' });
        expect(scheduler.pendingCount()).toBe(0);
        expect(changes.at(-1)?.kind).toBe('manual-step');
        expect(changes.at(-1)?.message).toMatch(/paused for manual section stepping/i);

        changes.length = 0;
        controller.manualStep(11);
        controller.manualStep(12);
        expect(controller.getState()).toMatchObject({ step: 12, playing: false });
        expect(changes.map((change) => change.state.step)).toEqual([11, 12]);
        expect(changes.every((change) => change.message === undefined)).toBe(true);
        expect(scheduler.pendingCount()).toBe(0);

        const sameStep = setup();
        sameStep.controller.play();
        sameStep.controller.manualStep(0);
        expect(sameStep.controller.getState()).toMatchObject({ step: 0, playing: false });
        expect(sameStep.changes.at(-1)?.stepChanged).toBe(false);
        expect(sameStep.changes.at(-1)?.message).toMatch(/paused for manual section stepping/i);
    });

    it('issues at most one animation frame request per controller and ignores stale callbacks', () => {
        const { scheduler, controller, changes } = setup();
        controller.play();
        expect(scheduler.requested).toBe(1);
        expect(scheduler.pendingCount()).toBe(1);
        controller.setSpeed(2);
        controller.setLoop(true);
        controller.setReducedMotion(false);
        expect(scheduler.requested).toBe(1);
        expect(scheduler.pendingCount()).toBe(1);

        const stale = [...scheduler.pending.values()][0];
        controller.pause('user');
        expect(scheduler.pendingCount()).toBe(0);
        changes.length = 0;
        stale(5000);
        expect(controller.getState()).toMatchObject({ step: 0, playing: false });
        expect(changes).toHaveLength(0);

        const oldCallback = (() => {
            controller.play();
            const callback = [...scheduler.pending.values()][0];
            controller.pause('user');
            scheduler.nowMs = 0;
            controller.play();
            return callback;
        })();
        changes.length = 0;
        oldCallback(5000);
        expect(controller.getState()).toMatchObject({ step: 0, playing: true });
        expect(changes).toHaveLength(0);
        const current = [...scheduler.pending.values()][0];
        current(woutPlaybackStepDurationMs(72, 2));
        expect(controller.getState().step).toBe(1);
    });

    it('cancels pending frames on dispose and ignores late callbacks and later method calls', () => {
        const { scheduler, controller, changes } = setup();
        controller.play();
        const stale = [...scheduler.pending.values()][0];
        controller.dispose();
        expect(controller.isFrameScheduled()).toBe(false);
        expect(scheduler.pendingCount()).toBe(0);
        expect(controller.getState()).toMatchObject({ playing: false, phase: 'idle' });

        changes.length = 0;
        stale(10000);
        controller.play();
        controller.setSpeed(2);
        controller.manualStep(5);
        expect(controller.getState()).toMatchObject({ step: 0, playing: false });
        expect(changes).toHaveLength(0);
        expect(scheduler.pendingCount()).toBe(0);
    });
});

describe('WOUT playback lifecycle signals, reduced motion and independent editors', () => {
    it('keeps independent per-editor controllers isolated', () => {
        const first = setup();
        const second = setup();
        first.controller.play();
        first.scheduler.frame(500);
        expect(first.controller.getState().step).toBeGreaterThan(0);
        expect(second.controller.getState()).toMatchObject({ step: 0, playing: false });
        expect(second.scheduler.requested).toBe(0);
        second.controller.manualStep(20);
        expect(second.controller.getState().step).toBe(20);
        expect(first.controller.getState().step).toBeGreaterThan(0);
        second.controller.dispose();
        expect(first.controller.getState().playing).toBe(true);
        expect(first.scheduler.pendingCount()).toBe(1);
    });

    it('pauses and announces for background, inactive, hide, detach, reload, context loss, export and motion signals', () => {
        const cases: readonly [Parameters<WoutPlaybackController['pause']>[0], RegExp][] = [
            ['hidden', /hidden/i],
            ['inactive', /inactive/i],
            ['detach', /detached/i],
            ['reload', /reload/i],
            ['context-loss', /graphics context/i],
            ['environment', /Python environment/i],
            ['export', /export/i],
            ['motion', /motion preference/i],
            ['user', /paused/i]
        ];
        for (const [reason, pattern] of cases) {
            const { scheduler, controller, changes } = setup();
            scheduler.nowMs = 0;
            controller.play();
            scheduler.frame(woutPlaybackStepDurationMs(72, 1));
            expect(controller.getState().step).toBe(1);
            controller.pause(reason);
            expect(controller.getState()).toMatchObject({ step: 1, playing: false, phase: 'idle' });
            expect(scheduler.pendingCount()).toBe(0);
            const last = changes.at(-1);
            expect(last?.kind).toBe('pause');
            expect(last?.message).toMatch(pattern);
            expect(last?.message).toMatch(/paused/i);
            expect(last?.message).toMatch(/section 1 degrees/i);
        }
    });

    it('respects reduced motion: no autoplay, manual stepping works, explicit play works, preference change pauses', () => {
        const { scheduler, controller, changes } = setup({ reducedMotion: true });
        expect(controller.getState()).toMatchObject({ playing: false, reducedMotion: true });
        expect(scheduler.requested).toBe(0);
        controller.manualStep(3);
        expect(controller.getState().step).toBe(3);
        expect(scheduler.requested).toBe(0);

        scheduler.nowMs = 100;
        controller.play();
        expect(controller.getState()).toMatchObject({ playing: true, step: 3 });
        expect(changes.at(-1)?.kind).toBe('play');
        expect(changes.at(-1)?.message).toMatch(/explicit start with reduced motion/i);
        expect(scheduler.pendingCount()).toBe(1);

        controller.setReducedMotion(false);
        expect(controller.getState()).toMatchObject({ playing: false, reducedMotion: false });
        expect(scheduler.pendingCount()).toBe(0);
        expect(changes.at(-1)?.kind).toBe('reduced-motion');
        expect(changes.at(-1)?.message).toMatch(/paused at section/i);

        controller.setReducedMotion(true);
        expect(controller.getState()).toMatchObject({ playing: false, reducedMotion: true });
        expect(changes.at(-1)?.message).toMatch(/manual stepping available/i);
        expect(scheduler.pendingCount()).toBe(0);

        const off = setup();
        off.controller.play();
        off.controller.setReducedMotion(true);
        expect(off.controller.getState()).toMatchObject({ playing: false, reducedMotion: true });
        expect(off.scheduler.pendingCount()).toBe(0);
        expect(off.changes.at(-1)?.message).toMatch(/Reduced motion preference on.*paused/i);
    });

    it('resets paused at zero while preserving speed and loop preferences', () => {
        const { scheduler, controller, changes } = setup();
        controller.setSpeed(2);
        controller.setLoop(true);
        changes.length = 0;
        controller.play();
        scheduler.frame(woutPlaybackStepDurationMs(72, 2) * 3);
        expect(controller.getState().step).toBe(3);
        expect(controller.getState().playing).toBe(true);

        changes.length = 0;
        controller.reset({ stepCount: 72, nfp: 3, step: 0, silent: true });
        expect(controller.getState()).toMatchObject({
            step: 0,
            playing: false,
            phase: 'idle',
            speed: 2,
            loop: true,
            nfp: 3
        });
        expect(scheduler.pendingCount()).toBe(0);
        expect(changes).toHaveLength(0);
        controller.syncStep(4);
        expect(controller.getState().step).toBe(4);
        controller.reset({ step: 0 });
        expect(changes.at(-1)?.kind).toBe('reset');
    });

    it('does not rebase timing when the widget syncs the already-applied step during a change callback', () => {
        const scheduler = new FakeScheduler();
        let controller: WoutPlaybackController;
        const steps: number[] = [];
        controller = createWoutPlaybackController({
            stepCount: 72,
            nfp: 5,
            scheduler,
            onChange: (change) => {
                if (change.stepChanged) {
                    steps.push(change.state.step);
                    controller.syncStep(change.state.step);
                }
            }
        });
        const step = woutPlaybackStepDurationMs(72, 1);
        controller.play();
        scheduler.frame(step * 2);
        expect(controller.getState().step).toBe(2);
        scheduler.frame(step * 4);
        expect(controller.getState().step).toBe(4);
        expect(steps).toEqual([2, 4]);
    });

    it('keeps pure tick duplicate-free and exposes exact setSpeed/time helpers', () => {
        const state = createWoutPlaybackState({ stepCount: 4, nfp: 5 });
        const playing = playWoutPlayback(state, 0).state;
        const first = tickWoutPlayback(playing, 1500);
        expect(first.state.step).toBe(1);
        expect(first.change?.kind).toBe('step');
        const duplicate = tickWoutPlayback(first.state, 1500);
        expect(duplicate.state).toBe(first.state);
        expect(duplicate.change).toBeUndefined();
        const looped = setWoutPlaybackLoop(playing, true).state;
        expect(looped.loop).toBe(true);
        const slowed = setWoutPlaybackSpeed(first.state, 0.5, 1500);
        expect(slowed.state).toMatchObject({ speed: 0.5, step: 1, anchorStep: 1, anchorTimeMs: 1500 });
        expect(setWoutPlaybackReducedMotion(looped, true).state).toMatchObject({
            reducedMotion: true,
            playing: false
        });
    });
});
