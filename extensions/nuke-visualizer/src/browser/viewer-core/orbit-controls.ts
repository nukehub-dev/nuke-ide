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
 * Shared orbit navigation for the native 3D viewers.
 *
 * Replaces the hand-rolled theta/phi orbit state that used to live in each
 * native viewer widget (`attachOrbitHandlers` + manual `applyOrbit`/`panBy`,
 * which fought the camera on every drag) with three.js OrbitControls:
 * left-drag orbits, wheel dollies, right-drag pans, with damping enabled.
 * OrbitControls applies gestures to the camera itself and notifies through
 * its `change` event, so widgets stay render-on-demand (no animation loop):
 * the `onChange` callback repaints the canvas per gesture.
 *
 * Damping note: with `enableDamping` the controls only settle when
 * `update()` runs every frame while the camera moves — a bare `change`
 * listener leaves the decay frozen mid-gesture (the slow/stuck orbit felt
 * on large models). `createOrbitControls` therefore runs a small rAF drive
 * loop from the controls `start` event until the camera settles after
 * `end`, and coalesces the `change` stream so `onChange` (renderer repaint
 * + ViewCube/measure overlay pushes, all imperative DOM/three writes, never
 * React state) runs at most once per frame and never while the tab is
 * hidden. Visual output is unchanged: same damping curve, same repaint.
 *
 * The module is Theia-free (no imports from `@theia/*`, keeping viewer-core
 * pure and testable): widgets pass their camera and renderer canvas in and
 * get a disposable handle back. `OrbitControls` itself loads through the
 * same dynamic `import('three/examples/jsm/controls/OrbitControls.js')`
 * style as nuke-cad's viewport, so the bundler resolves it identically.
 *
 * The fit math over plain min/max triples is pure and vitest-covered; only
 * `createOrbitControls` touches the DOM and three.js.
 */

import * as THREE from 'three';

/** One corner of an axis-aligned bounding box, as a plain triple. */
export type BoundsCorner = readonly [number, number, number];

/** Legacy multiplier applied to the bounding-sphere radius (kept for API compatibility). */
export const ORBIT_FIT_FACTOR = 2.2;

/** Default symmetric margin (fraction of each viewport dimension) for projected-corner fits. */
export const ORBIT_FIT_MARGIN = 0.05;

/** Damping inertia applied to orbit gestures (three.js default, kept explicit so the feel is pinned). */
export const ORBIT_DAMPING_FACTOR = 0.05;

/** Floor for fit distances so degenerate bounds never collapse the camera. */
export const ORBIT_MIN_DISTANCE = 1e-6;

/** Fallback view direction when the camera sits exactly on the fit target. */
export const ORBIT_DEFAULT_DIRECTION: BoundsCorner = [1, 1, 1];

/**
 * Default relative tolerance for {@link orbitPosesEqual}: each component may
 * differ by at most this fraction of its magnitude (with an absolute floor of
 * the epsilon itself for near-zero coordinates), so the check scales from
 * millimetre datasets to kilometre ones.
 */
export const ORBIT_POSE_EPSILON = 1e-6;

/** Fallback vertical FOV (degrees) when a camera reports an unusable one; every native viewer camera uses 45. */
export const ORBIT_DEFAULT_FOV_DEGREES = 45;

/**
 * Standard CAD-style views offered by the viewer nav cluster. Y-up three.js
 * convention (unlike nuke-cad's Z-up viewport, whose directions differ):
 * top looks down +Y, front looks down +Z, right looks down +X.
 */
export type StandardView = 'iso' | 'top' | 'front' | 'right';

/** Camera direction for each standard view, as a plain triple. Pure data. */
export const STANDARD_VIEW_DIRECTIONS: Record<StandardView, BoundsCorner> = {
    iso: [1, 1, 1],
    top: [0, 1, 0],
    front: [0, 0, 1],
    right: [1, 0, 0]
};

/** Direction triple for a standard view name. Pure. */
export function standardViewDirection(view: StandardView): BoundsCorner {
    return STANDARD_VIEW_DIRECTIONS[view];
}

/** Center of `min`/`max` bounds. Pure. */
export function boundsCenter(min: BoundsCorner, max: BoundsCorner): [number, number, number] {
    return [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
}

/** Half the diagonal length of `min`/`max` bounds (bounding-sphere radius). Pure. */
export function boundsRadius(min: BoundsCorner, max: BoundsCorner): number {
    const dx = max[0] - min[0];
    const dy = max[1] - min[1];
    const dz = max[2] - min[2];
    return Math.sqrt(dx * dx + dy * dy + dz * dz) / 2;
}

/**
 * Fit distance for a bounding-sphere radius. Non-finite radii collapse to the
 * floor. Pure.
 *
 * Aspect-aware: when the viewport is narrower than tall, the horizontal FOV
 * is the limiting one, so the legacy distance grows to keep the sphere at the
 * same fraction of the limiting FOV it occupied vertically. At aspect >= 1
 * (and for unusable aspect/FOV inputs) the distance is exactly the legacy
 * `radius * ORBIT_FIT_FACTOR`, so wide viewports keep their framing. This is
 * what makes a resize refit move the camera at all: the legacy formula alone
 * ignores the canvas aspect and would re-apply the identical distance.
 */
export function fitDistanceForRadius(radius: number, aspect = 1, fovDegrees = ORBIT_DEFAULT_FOV_DEGREES): number {
    if (!Number.isFinite(radius)) {
        return ORBIT_MIN_DISTANCE;
    }
    const base = Math.max(radius * ORBIT_FIT_FACTOR, ORBIT_MIN_DISTANCE);
    if (radius <= 0 || !Number.isFinite(aspect) || aspect <= 0 || !Number.isFinite(fovDegrees) || fovDegrees <= 0 || fovDegrees >= 180) {
        return base;
    }
    const halfVertical = (fovDegrees * Math.PI) / 360;
    const halfHorizontal = Math.atan(Math.tan(halfVertical) * aspect);
    const limiting = Math.min(halfVertical, halfHorizontal);
    if (limiting >= halfVertical) {
        return base;
    }
    // Preserve the legacy angular-fraction fill of the bounding sphere:
    // tan(angular radius) scales with tan(limiting half-FOV) / tan(vertical).
    const sinLegacy = Math.min(1, radius / base);
    const tanLegacy = sinLegacy / Math.sqrt(Math.max(0, 1 - sinLegacy * sinLegacy));
    const desiredTan = tanLegacy * (Math.tan(limiting) / Math.tan(halfVertical));
    const desiredSin = desiredTan / Math.sqrt(1 + desiredTan * desiredTan);
    if (!(desiredSin > 0) || !Number.isFinite(desiredSin)) {
        return base;
    }
    return Math.max(radius / desiredSin, ORBIT_MIN_DISTANCE);
}

/** Normalized unusable edge fractions of the canvas (overlays such as the bottom toolbar). */
export interface OrbitFitInsets {
    readonly left: number;
    readonly right: number;
    readonly top: number;
    readonly bottom: number;
}

/** Options for fitting bounds to the actual perspective frustum. */
export interface FitBoundsOptions {
    readonly aspect?: number;
    readonly fovDegrees?: number;
    /** Symmetric breathing room applied on every side (fraction of the canvas, default 0.05). */
    readonly margin?: number;
    /** Unusable normalized edge fractions (toolbar/overlay safe area). */
    readonly insets?: Partial<OrbitFitInsets>;
}

export interface ProjectedNdcBounds {
    readonly minX: number;
    readonly maxX: number;
    readonly minY: number;
    readonly maxY: number;
}

type Vec3 = readonly [number, number, number];

function normalizeDirection(direction: BoundsCorner | undefined): [number, number, number] {
    const raw = direction ?? ORBIT_DEFAULT_DIRECTION;
    if (!raw.every((value) => Number.isFinite(value))) {
        return [ORBIT_DEFAULT_DIRECTION[0], ORBIT_DEFAULT_DIRECTION[1], ORBIT_DEFAULT_DIRECTION[2]];
    }
    const length = Math.hypot(raw[0], raw[1], raw[2]);
    if (!(length > 1e-12)) {
        return [ORBIT_DEFAULT_DIRECTION[0], ORBIT_DEFAULT_DIRECTION[1], ORBIT_DEFAULT_DIRECTION[2]];
    }
    return [raw[0] / length, raw[1] / length, raw[2] / length];
}

function cross3(left: Vec3, right: Vec3): [number, number, number] {
    return [left[1] * right[2] - left[2] * right[1], left[2] * right[0] - left[0] * right[2], left[0] * right[1] - left[1] * right[0]];
}

function normalize3(vector: Vec3): [number, number, number] | undefined {
    const length = Math.hypot(vector[0], vector[1], vector[2]);
    if (!(length > 1e-12)) {
        return undefined;
    }
    return [vector[0] / length, vector[1] / length, vector[2] / length];
}

/** Camera right/up basis for an eye direction (eye - target), matching three.js lookAt. */
function cameraFitBasis(direction: Vec3): {
    readonly right: [number, number, number];
    readonly up: [number, number, number];
} {
    let upHint: Vec3 = [0, 1, 0];
    let right = normalize3(cross3(upHint, direction));
    if (!right) {
        upHint = Math.abs(direction[2]) < 0.999 ? [0, 0, 1] : [1, 0, 0];
        right = normalize3(cross3(upHint, direction)) ?? [1, 0, 0];
    }
    const up = normalize3(cross3(direction, right)) ?? [0, 1, 0];
    return { right, up };
}

function normalizedViewportBounds(options: FitBoundsOptions): {
    readonly aspect: number;
    readonly fovDegrees: number;
    readonly tanV: number;
    readonly tanH: number;
    readonly xMin: number;
    readonly xMax: number;
    readonly yMin: number;
    readonly yMax: number;
} {
    const aspect = options.aspect !== undefined && Number.isFinite(options.aspect) && options.aspect > 0 ? options.aspect : 1;
    const fovDegrees =
        options.fovDegrees !== undefined && Number.isFinite(options.fovDegrees) && options.fovDegrees > 0 && options.fovDegrees < 180
            ? options.fovDegrees
            : ORBIT_DEFAULT_FOV_DEGREES;
    const margin =
        options.margin !== undefined && Number.isFinite(options.margin) ? Math.min(0.4, Math.max(0, options.margin)) : ORBIT_FIT_MARGIN;
    const inset = (value: number | undefined): number =>
        value !== undefined && Number.isFinite(value) ? Math.min(0.45, Math.max(0, value)) : 0;
    let left = inset(options.insets?.left) + margin;
    let right = inset(options.insets?.right) + margin;
    let top = inset(options.insets?.top) + margin;
    let bottom = inset(options.insets?.bottom) + margin;
    if (left + right >= 0.98) {
        const scale = 0.98 / (left + right);
        left *= scale;
        right *= scale;
    }
    if (top + bottom >= 0.98) {
        const scale = 0.98 / (top + bottom);
        top *= scale;
        bottom *= scale;
    }
    const halfVertical = (fovDegrees * Math.PI) / 360;
    const tanV = Math.tan(halfVertical);
    return {
        aspect,
        fovDegrees,
        tanV,
        tanH: tanV * aspect,
        xMin: -1 + 2 * left,
        xMax: 1 - 2 * right,
        yMin: -1 + 2 * bottom,
        yMax: 1 - 2 * top
    };
}

function boundsCorners(min: BoundsCorner, max: BoundsCorner): Vec3[] {
    const corners: Vec3[] = [];
    for (const x of [min[0], max[0]]) {
        for (const y of [min[1], max[1]]) {
            for (const z of [min[2], max[2]]) {
                corners.push([x, y, z]);
            }
        }
    }
    return corners;
}

/**
 * Fit distance for a box using actual perspective projection of all eight
 * corners, the limiting aspect/FOV, a margin and optional overlay insets.
 * Unlike the legacy bounding-sphere factor, this guarantees every box corner
 * projects inside the safe area (and therefore any geometry contained in the
 * box, including curved/toroidal surfaces bounded by it).
 */
export function fitDistanceForBounds(
    min: BoundsCorner,
    max: BoundsCorner,
    direction: BoundsCorner = ORBIT_DEFAULT_DIRECTION,
    options: FitBoundsOptions = {}
): number {
    if (!min.every(Number.isFinite) || !max.every(Number.isFinite)) {
        return ORBIT_MIN_DISTANCE;
    }
    const ndc = normalizedViewportBounds(options);
    const dir = normalizeDirection(direction);
    const { right, up } = cameraFitBasis(dir);
    const center = boundsCenter(min, max);
    const radius = boundsRadius(min, max);
    let required = 0;
    let maxTowardCamera = 0;
    for (const corner of boundsCorners(min, max)) {
        const rel: Vec3 = [corner[0] - center[0], corner[1] - center[1], corner[2] - center[2]];
        const x = rel[0] * right[0] + rel[1] * right[1] + rel[2] * right[2];
        const y = rel[0] * up[0] + rel[1] * up[1] + rel[2] * up[2];
        const towardCamera = rel[0] * dir[0] + rel[1] * dir[1] + rel[2] * dir[2];
        if (towardCamera > maxTowardCamera) {
            maxTowardCamera = towardCamera;
        }
        if (Math.abs(x) > 1e-12) {
            const bound = x > 0 ? ndc.xMax : -ndc.xMin;
            if (bound > 1e-6) {
                required = Math.max(required, towardCamera + Math.abs(x) / (bound * ndc.tanH));
            }
        }
        if (Math.abs(y) > 1e-12) {
            const bound = y > 0 ? ndc.yMax : -ndc.yMin;
            if (bound > 1e-6) {
                required = Math.max(required, towardCamera + Math.abs(y) / (bound * ndc.tanV));
            }
        }
    }
    const frontFloor = maxTowardCamera + Math.max(ORBIT_MIN_DISTANCE, radius * 0.25);
    return Math.max(required, frontFloor, ORBIT_MIN_DISTANCE);
}

/** Project the eight bounds corners into normalized device coordinates (for tests/diagnostics). */
export function projectBoundsToNdc(
    min: BoundsCorner,
    max: BoundsCorner,
    direction: BoundsCorner,
    distance: number,
    options: Pick<FitBoundsOptions, 'aspect' | 'fovDegrees'> = {}
): ProjectedNdcBounds {
    const ndc = normalizedViewportBounds(options);
    const dir = normalizeDirection(direction);
    const { right, up } = cameraFitBasis(dir);
    const center = boundsCenter(min, max);
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const corner of boundsCorners(min, max)) {
        const rel: Vec3 = [corner[0] - center[0], corner[1] - center[1], corner[2] - center[2]];
        const x = rel[0] * right[0] + rel[1] * right[1] + rel[2] * right[2];
        const y = rel[0] * up[0] + rel[1] * up[1] + rel[2] * up[2];
        const towardCamera = rel[0] * dir[0] + rel[1] * dir[1] + rel[2] * dir[2];
        const depth = Math.max(distance - towardCamera, 1e-12);
        const px = x / (depth * ndc.tanH);
        const py = y / (depth * ndc.tanV);
        minX = Math.min(minX, px);
        maxX = Math.max(maxX, px);
        minY = Math.min(minY, py);
        maxY = Math.max(maxY, py);
    }
    return { minX, maxX, minY, maxY };
}

/** Callbacks for a managed OrbitControls instance. */
export interface OrbitControlsCallbacks {
    /** Render-on-demand repaint, invoked on every controls change. */
    onChange: () => void;
    /** Invoked when the user starts interacting (orbit/zoom/pan). */
    onStart?: () => void;
}

/**
 * Minimal structural surface of OrbitControls used by this module (same
 * approach as nuke-cad's `OrbitControlsCtor` parameter typing, so no static
 * import from `three/examples/` is needed).
 */
export interface ManagedOrbitControls {
    enableDamping: boolean;
    dampingFactor: number;
    /** Master input switch (false ignores orbit/zoom/pan gestures). */
    enabled: boolean;
    target: THREE.Vector3;
    update: () => void;
    addEventListener: (type: string, listener: () => void) => void;
    removeEventListener: (type: string, listener: () => void) => void;
    dispose: () => void;
}

/** Disposable OrbitControls wiring owned by one viewer widget. */
/** Snapshot of the orbit camera for viewer-state save/restore. */
export interface OrbitControlsPose {
    readonly position: BoundsCorner;
    readonly target: BoundsCorner;
    readonly up?: BoundsCorner;
}

/**
 * True when two poses agree on camera position and orbit target within a
 * relative epsilon (see {@link ORBIT_POSE_EPSILON}); the camera up vector is
 * not compared because orbit gestures never change it and pose restores clear
 * fitted-state eligibility explicitly. Non-finite components never compare
 * equal. Pure.
 */
export function orbitPosesEqual(a: OrbitControlsPose, b: OrbitControlsPose, epsilon = ORBIT_POSE_EPSILON): boolean {
    if (!Number.isFinite(epsilon) || epsilon < 0) {
        return false;
    }
    const pairs: readonly (readonly [BoundsCorner, BoundsCorner])[] = [
        [a.position, b.position],
        [a.target, b.target]
    ];
    for (const [left, right] of pairs) {
        for (let axis = 0; axis < 3; axis++) {
            const l = left[axis];
            const r = right[axis];
            if (!Number.isFinite(l) || !Number.isFinite(r)) {
                return false;
            }
            const tolerance = epsilon * Math.max(1, Math.abs(l), Math.abs(r));
            if (Math.abs(l - r) > tolerance) {
                return false;
            }
        }
    }
    return true;
}

export interface OrbitControlsHandle {
    /** Frame `min`/`max` bounds: sets the target and projected-corner distance, keeping the current direction. */
    fitBounds: (min: BoundsCorner, max: BoundsCorner, options?: FitBoundsOptions) => void;
    /** Snap the camera to a view direction, keeping the target and distance. */
    setViewDirection: (direction: BoundsCorner) => void;
    /** Dolly toward (`factor` < 1) or away (`factor` > 1) from the target. */
    zoomBy: (factor: number) => void;
    /** Current camera position/target/up (for saved views). */
    getPose: () => OrbitControlsPose;
    /** Restore a saved camera pose (no animation). */
    setPose: (pose: OrbitControlsPose) => void;
    /**
     * Re-frame the bounds of the last `fitBounds` call at the camera's current
     * aspect/FOV, preserving the current direction. Only fires while the
     * current pose still equals the pose that fit produced (within
     * {@link ORBIT_POSE_EPSILON}); any intervening orbit/zoom/pan gesture,
     * `setViewDirection`/`zoomBy` snap, or `setPose` restore clears that
     * eligibility until the next explicit fit. Returns whether it refit.
     * Resize callers may pass updated inset/aspect options.
     */
    refitFittedBounds: (options?: FitBoundsOptions) => boolean;
    /**
     * Enable/disable gesture input (canvas picking gestures such as slice-plane
     * drags disable orbit for their duration so the two never fight).
     */
    setEnabled: (enabled: boolean) => void;
    /** Remove listeners and release the controls. */
    dispose: () => void;
}

/**
 * rAF-coalesced repaint notifier for the camera loop. OrbitControls fires
 * `change` per input event (several per frame during a drag); each host
 * repaint re-renders the whole scene plus the ViewCube/measure overlay
 * pushes, so notifying synchronously multiplies full-scene renders. The
 * notifier collapses a burst into one `onChange` per animation frame and
 * drops the repaint while the tab is hidden (the camera already moved; the
 * next visible change repaints). Host `onChange` implementations perform
 * direct three.js/DOM writes only — never React state — so the loop cannot
 * re-render the widget tree; see the vitest for the coalescing contract.
 *
 * Theia-free and DOM-light (only `requestAnimationFrame` /
 * `cancelAnimationFrame` / `document.hidden`), so it is unit-testable with
 * stubbed frame functions.
 */
export interface CoalescedChangeNotifier {
    /** Record one controls change (schedules at most one repaint per frame). */
    notify: () => void;
    /** True while a repaint is scheduled but not yet delivered. */
    readonly pending: boolean;
    /** Cancel a scheduled repaint (dispose path). */
    dispose: () => void;
}

export function createCoalescedChangeNotifier(
    onChange: () => void,
    frame: { requestAnimationFrame: (callback: () => void) => number; cancelAnimationFrame: (handle: number) => void } = globalThis,
    hidden: () => boolean = () => typeof document !== 'undefined' && document.hidden
): CoalescedChangeNotifier {
    let scheduled: number | undefined;
    return {
        notify: () => {
            if (scheduled !== undefined) {
                return;
            }
            scheduled = frame.requestAnimationFrame(() => {
                scheduled = undefined;
                // Hidden tabs skip the repaint (and its overlay pushes);
                // the camera state is already current, so nothing is lost.
                if (!hidden()) {
                    onChange();
                }
            });
        },
        get pending() {
            return scheduled !== undefined;
        },
        dispose: () => {
            if (scheduled !== undefined) {
                frame.cancelAnimationFrame(scheduled);
                scheduled = undefined;
            }
        }
    };
}

/**
 * Create and wire an OrbitControls instance on a renderer canvas.
 * Damping is enabled at {@link ORBIT_DAMPING_FACTOR}; right-drag pans, so
 * the context menu is suppressed on the canvas (matching the old
 * hand-rolled handlers).
 *
 * The `change` stream is rAF-coalesced (see
 * {@link createCoalescedChangeNotifier}) and a drive loop pumps
 * `controls.update()` from the `start` event until the damped camera
 * settles after `end` — without the loop the damping decay freezes
 * mid-gesture and orbiting feels slow/stuck.
 */
export async function createOrbitControls(
    camera: THREE.PerspectiveCamera,
    canvas: HTMLCanvasElement,
    callbacks: OrbitControlsCallbacks
): Promise<OrbitControlsHandle> {
    const { OrbitControls: OrbitControlsCtor } = await import('three/examples/jsm/controls/OrbitControls.js');
    const controls = new OrbitControlsCtor(camera, canvas) as ManagedOrbitControls;
    controls.enableDamping = true;
    controls.dampingFactor = ORBIT_DAMPING_FACTOR;
    let disposed = false;
    const notifier = createCoalescedChangeNotifier(() => {
        if (!disposed) {
            callbacks.onChange();
        }
    });
    // Set while the drive loop runs; `change` events flip it so the loop
    // keeps pumping `update()` while damped motion persists after `end`.
    let movedSinceUpdate = false;
    let interacting = false;
    let driveScheduled = false;
    const drive = (): void => {
        driveScheduled = false;
        if (disposed) {
            return;
        }
        movedSinceUpdate = false;
        controls.update();
        if (movedSinceUpdate || interacting) {
            driveScheduled = true;
            requestAnimationFrame(drive);
        }
    };
    const kickDrive = (): void => {
        if (!driveScheduled && !disposed) {
            driveScheduled = true;
            requestAnimationFrame(drive);
        }
    };
    const handleChange = (): void => {
        if (!disposed) {
            movedSinceUpdate = true;
            notifier.notify();
        }
    };
    controls.addEventListener('change', handleChange);
    const handleStart = (): void => {
        if (disposed) {
            return;
        }
        interacting = true;
        kickDrive();
        callbacks.onStart?.();
    };
    controls.addEventListener('start', handleStart);
    // Fitted-pose tracking for resize refits: `fitBounds` records the pose and
    // bounds it produced; a gesture that ends away from that pose (orbit,
    // zoom, or pan — a click that never moves the camera keeps eligibility)
    // clears it permanently until the next explicit fit.
    let fittedPose: OrbitControlsPose | undefined;
    let fittedBounds: { readonly min: BoundsCorner; readonly max: BoundsCorner } | undefined;
    let fittedStyle: Pick<FitBoundsOptions, 'margin' | 'insets'> | undefined;
    const snapshotPose = (): OrbitControlsPose => ({
        position: [camera.position.x, camera.position.y, camera.position.z],
        target: [controls.target.x, controls.target.y, controls.target.z],
        up: [camera.up.x, camera.up.y, camera.up.z]
    });
    const clearFittedBounds = (): void => {
        fittedPose = undefined;
        fittedBounds = undefined;
        fittedStyle = undefined;
    };
    const cloneFitStyle = (options: FitBoundsOptions | undefined): Pick<FitBoundsOptions, 'margin' | 'insets'> | undefined =>
        options
            ? {
                  ...(options.margin !== undefined ? { margin: options.margin } : {}),
                  ...(options.insets ? { insets: { ...options.insets } } : {})
              }
            : undefined;
    const applyFitBounds = (min: BoundsCorner, max: BoundsCorner, style: Pick<FitBoundsOptions, 'margin' | 'insets'> | undefined): void => {
        const center = boundsCenter(min, max);
        const target = new THREE.Vector3(center[0], center[1], center[2]);
        const direction = camera.position.clone().sub(controls.target);
        if (direction.lengthSq() < 1e-12) {
            direction.set(ORBIT_DEFAULT_DIRECTION[0], ORBIT_DEFAULT_DIRECTION[1], ORBIT_DEFAULT_DIRECTION[2]);
        }
        direction.normalize();
        const distance = fitDistanceForBounds(min, max, [direction.x, direction.y, direction.z], {
            aspect: camera.aspect,
            fovDegrees: camera.fov,
            ...(style?.margin !== undefined ? { margin: style.margin } : {}),
            ...(style?.insets ? { insets: style.insets } : {})
        });
        controls.target.copy(target);
        camera.position.copy(target).addScaledVector(direction, distance);
        controls.update();
        fittedBounds = { min: [min[0], min[1], min[2]], max: [max[0], max[1], max[2]] };
        fittedStyle = style;
        fittedPose = snapshotPose();
    };
    const handleEnd = (): void => {
        interacting = false;
        if (fittedPose && !orbitPosesEqual(snapshotPose(), fittedPose)) {
            clearFittedBounds();
        }
    };
    controls.addEventListener('end', handleEnd);
    const suppressMenu = (event: Event): void => event.preventDefault();
    canvas.addEventListener('contextmenu', suppressMenu);
    return {
        fitBounds: (min, max, options) => {
            if (disposed) {
                return;
            }
            fittedStyle = cloneFitStyle(options);
            applyFitBounds(min, max, fittedStyle);
        },
        setViewDirection: (direction) => {
            if (disposed) {
                return;
            }
            const viewDir = new THREE.Vector3(direction[0], direction[1], direction[2]);
            if (viewDir.lengthSq() < 1e-12) {
                return;
            }
            viewDir.normalize();
            clearFittedBounds();
            const distance = Math.max(camera.position.distanceTo(controls.target), ORBIT_MIN_DISTANCE);
            camera.position.copy(controls.target).addScaledVector(viewDir, distance);
            controls.update();
        },
        zoomBy: (factor) => {
            if (disposed || !Number.isFinite(factor) || factor <= 0) {
                return;
            }
            clearFittedBounds();
            const offset = camera.position.clone().sub(controls.target).multiplyScalar(factor);
            camera.position.copy(controls.target).add(offset);
            controls.update();
        },
        getPose: () => snapshotPose(),
        setPose: (pose) => {
            if (disposed) {
                return;
            }
            // A restore owns the camera now: never refit over a saved view.
            clearFittedBounds();
            const { position, target, up } = pose;
            if (position.every(Number.isFinite) && target.every(Number.isFinite)) {
                camera.position.set(position[0], position[1], position[2]);
                controls.target.set(target[0], target[1], target[2]);
            }
            if (up && up.every(Number.isFinite)) {
                camera.up.set(up[0], up[1], up[2]);
            }
            camera.lookAt(controls.target);
            controls.update();
        },
        refitFittedBounds: (options) => {
            if (disposed || !fittedPose || !fittedBounds) {
                return false;
            }
            if (!orbitPosesEqual(snapshotPose(), fittedPose)) {
                // The pose moved by a path that did not clear eligibility
                // (e.g. a direct camera write): drop it for good.
                clearFittedBounds();
                return false;
            }
            // Current direction equals the fitted direction, so the fit keeps
            // it and only the projected distance moves for the new viewport.
            const style = options !== undefined ? cloneFitStyle(options) : fittedStyle;
            applyFitBounds(fittedBounds.min, fittedBounds.max, style);
            return true;
        },
        setEnabled: (enabled) => {
            if (!disposed) {
                controls.enabled = enabled;
            }
        },
        dispose: () => {
            if (disposed) {
                return;
            }
            disposed = true;
            notifier.dispose();
            controls.removeEventListener('change', handleChange);
            controls.removeEventListener('start', handleStart);
            controls.removeEventListener('end', handleEnd);
            canvas.removeEventListener('contextmenu', suppressMenu);
            controls.dispose();
        }
    };
}
