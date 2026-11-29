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

import type { Event as TheiaEvent } from '@theia/core/lib/common/event';
import { MathUtils, WebGLRenderer } from 'three';
import { createTorusScene, TORUS_REACTIONS, TorusPose } from './nuke-ai-torus-model';

const REST_YAW = -0.12;
const REST_PITCH = -0.04;
const MAX_YAW = MathUtils.degToRad(34);
const MAX_PITCH = MathUtils.degToRad(22);
const BLINK_MS = 225;
const FACE_MS = 1600;
const DISPLAY_MS = 1900;

/** Attach the renderer to one welcome mark. Leave the SVG in place if WebGL is unavailable. */
export function mountTorusPreview(
    button: HTMLButtonElement,
    stage: HTMLSpanElement,
    onColorsChanged: TheiaEvent<void>,
    onReady: (ready: boolean) => void
): (() => void) | undefined {
    const owner = button.ownerDocument.defaultView;
    if (!owner) {
        return;
    }

    const canvas = button.ownerDocument.createElement('canvas');
    const options = { alpha: true, antialias: true };
    let renderer: WebGLRenderer;
    try {
        if (!canvas.getContext('webgl2', options)) {
            return;
        }
        renderer = new WebGLRenderer({ canvas, ...options });
    } catch {
        return;
    }

    const model = createTorusScene();
    const { helmet, expressions, blinkEyes, displayMotion } = model;
    const reduceMotion = owner.matchMedia('(prefers-reduced-motion: reduce)');
    renderer.setClearColor(0, 0);
    stage.append(canvas);

    let size = 0;
    let available = true;
    let targetYaw = REST_YAW;
    let targetPitch = REST_PITCH;
    let frame: { window: Window; id: number } | undefined;
    let lastFrame = 0;
    let blinkStarted: number | undefined;
    let blinkTimer: ReturnType<typeof setTimeout> | undefined;
    let poseTimer: ReturnType<typeof setTimeout> | undefined;
    let pose: TorusPose = 'rest';
    let poseStarted = 0;
    let nextReaction = 0;
    helmet.rotation.set(REST_PITCH, REST_YAW, 0);

    function render(): void {
        if (available && size > 0) {
            renderer.render(model.scene, model.camera);
        }
    }

    function applyTheme(): void {
        const window = button.ownerDocument.defaultView;
        const accent = window?.getComputedStyle(button).color ?? '#e28243';
        model.setAccent(accent);
        render();
    }

    function setEyeOpenness(value: number): void {
        for (const eye of blinkEyes) {
            eye.scale.y = value;
        }
    }

    function stopBlink(): void {
        clearTimeout(blinkTimer);
        blinkTimer = undefined;
        blinkStarted = undefined;
        setEyeOpenness(1);
    }

    function queueBlink(): void {
        if (!available || size === 0 || reduceMotion.matches || pose !== 'rest' || blinkTimer !== undefined) {
            return;
        }
        blinkTimer = setTimeout(
            () => {
                blinkTimer = undefined;
                if (!reduceMotion.matches) {
                    blinkStarted = performance.now();
                    scheduleFrame();
                }
            },
            3200 + Math.random() * 3400
        );
    }

    function updateBlink(time: number): void {
        if (blinkStarted === undefined) {
            return;
        }
        const progress = MathUtils.clamp((time - blinkStarted) / BLINK_MS, 0, 1);
        const closing = MathUtils.smoothstep(progress, 0, 0.34);
        const opening = MathUtils.smoothstep(progress, 0.44, 1);
        setEyeOpenness(1 - 0.91 * (closing - opening));
        if (progress === 1) {
            blinkStarted = undefined;
            queueBlink();
        }
    }

    function displayAnimation(): ((progress: number) => void) | undefined {
        return pose === 'atom' || pose === 'radiation' ? displayMotion[pose] : undefined;
    }

    function updateDisplay(time: number): boolean {
        const animate = displayAnimation();
        if (!animate) {
            return false;
        }
        const progress = reduceMotion.matches ? 0 : MathUtils.clamp((time - poseStarted) / DISPLAY_MS, 0, 1);
        animate(progress);
        return !reduceMotion.matches && progress < 1;
    }

    function showPose(next: TorusPose): void {
        stopBlink();
        expressions[pose].visible = false;
        expressions[next].visible = true;
        pose = next;
        poseStarted = performance.now();
        if (updateDisplay(poseStarted)) {
            scheduleFrame();
        }
        render();
        queueBlink();
    }

    function tick(): void {
        frame = undefined;
        const time = performance.now();
        const elapsed = lastFrame === 0 ? 1 / 60 : Math.min(0.05, (time - lastFrame) / 1000);
        lastFrame = time;
        helmet.rotation.y = MathUtils.damp(helmet.rotation.y, targetYaw, 11, elapsed);
        helmet.rotation.x = MathUtils.damp(helmet.rotation.x, targetPitch, 11, elapsed);
        updateBlink(time);
        const displayActive = updateDisplay(time);
        render();

        if (
            displayActive ||
            blinkStarted !== undefined ||
            Math.abs(helmet.rotation.y - targetYaw) + Math.abs(helmet.rotation.x - targetPitch) > 0.002
        ) {
            scheduleFrame();
        } else {
            lastFrame = 0;
        }
    }

    function cancelFrame(): void {
        if (frame) {
            frame.window.cancelAnimationFrame(frame.id);
            frame = undefined;
        }
        lastFrame = 0;
    }

    function scheduleFrame(): void {
        const window = button.ownerDocument.defaultView;
        if (!window || !available || size === 0 || reduceMotion.matches || frame?.window === window) {
            return;
        }
        if (frame) {
            cancelFrame();
        }
        frame = { window, id: window.requestAnimationFrame(tick) };
    }

    function recenter(): void {
        targetYaw = REST_YAW;
        targetPitch = REST_PITCH;
        scheduleFrame();
    }

    function onMotionChanged(): void {
        stopBlink();
        if (reduceMotion.matches) {
            cancelFrame();
            targetYaw = REST_YAW;
            targetPitch = REST_PITCH;
            helmet.rotation.set(REST_PITCH, REST_YAW, 0);
            updateDisplay(performance.now());
            render();
        } else {
            queueBlink();
            scheduleFrame();
        }
    }

    function onPointerMove(event: PointerEvent): void {
        if (reduceMotion.matches || event.pointerType === 'touch') {
            return;
        }
        const bounds = button.getBoundingClientRect();
        if (bounds.width && bounds.height) {
            targetYaw = MathUtils.clamp((2 * (event.clientX - bounds.left)) / bounds.width - 1, -1, 1) * MAX_YAW;
            targetPitch = MathUtils.clamp((2 * (event.clientY - bounds.top)) / bounds.height - 1, -1, 1) * MAX_PITCH;
            scheduleFrame();
        }
    }

    function onClick(): void {
        clearTimeout(poseTimer);
        showPose(TORUS_REACTIONS[nextReaction]);
        nextReaction = (nextReaction + 1) % TORUS_REACTIONS.length;
        poseTimer = setTimeout(() => showPose('rest'), displayAnimation() ? DISPLAY_MS : FACE_MS);
    }

    function onActivationKey(event: KeyboardEvent): void {
        if ((event.key === 'Enter' || event.key === ' ') && !event.altKey && !event.ctrlKey && !event.metaKey) {
            // The chat view and workbench also handle these keys.
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) {
                onClick();
            }
        }
    }

    function resize(): void {
        size = Math.round(button.clientWidth);
        if (size === 0) {
            stopBlink();
            cancelFrame();
            return;
        }
        const pixelRatio = button.ownerDocument.defaultView?.devicePixelRatio ?? 1;
        renderer.setPixelRatio(Math.min(pixelRatio, 2));
        renderer.setSize(size, size, false);
        applyTheme();
        queueBlink();
    }

    function onContextLost(event: Event): void {
        event.preventDefault();
        available = false;
        stopBlink();
        cancelFrame();
        onReady(false);
    }

    function onContextRestored(): void {
        available = true;
        resize();
        scheduleFrame();
        onReady(true);
    }

    const observer = new ResizeObserver(resize);
    observer.observe(button);
    const colors = onColorsChanged(applyTheme);
    reduceMotion.addEventListener('change', onMotionChanged);
    button.addEventListener('pointermove', onPointerMove);
    button.addEventListener('pointerleave', recenter);
    button.addEventListener('pointercancel', recenter);
    button.addEventListener('click', onClick);
    button.addEventListener('keydown', onActivationKey);
    canvas.addEventListener('webglcontextlost', onContextLost);
    canvas.addEventListener('webglcontextrestored', onContextRestored);
    resize();
    onReady(true);

    return () => {
        colors.dispose();
        observer.disconnect();
        stopBlink();
        cancelFrame();
        clearTimeout(poseTimer);
        reduceMotion.removeEventListener('change', onMotionChanged);
        button.removeEventListener('pointermove', onPointerMove);
        button.removeEventListener('pointerleave', recenter);
        button.removeEventListener('pointercancel', recenter);
        button.removeEventListener('click', onClick);
        button.removeEventListener('keydown', onActivationKey);
        canvas.removeEventListener('webglcontextlost', onContextLost);
        canvas.removeEventListener('webglcontextrestored', onContextRestored);
        model.dispose();
        renderer.dispose();
        renderer.forceContextLoss();
        canvas.remove();
    };
}
