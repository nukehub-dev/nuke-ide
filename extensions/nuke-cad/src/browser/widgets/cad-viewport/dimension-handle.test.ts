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
import * as THREE from 'three';
import {
    clampDimensionHandleValue,
    DIMENSION_HANDLE_BEHIND_CAMERA_REASON,
    DIMENSION_HANDLE_EXPLODED_REASON,
    DIMENSION_HANDLE_SECTION_CLIPPED_REASON,
    dimensionHandleDecimals,
    dimensionHandleDisplayedExtent,
    dimensionHandleGeometry,
    dimensionHandleIdentityOf,
    dimensionHandleMinimumValue,
    dimensionHandleRawValueFromAxisDelta,
    dimensionHandleScaleFactor,
    dimensionHandleViewDisabledReason,
    DimensionHandlePreviewGate,
    DimensionHandleSession,
    formatDimensionHandleDraftText,
    formatDimensionHandleReadout,
    isDimensionHandleIdentityCurrent,
    projectDimensionAxisScreen,
    projectDimensionWorldPoint,
    resolveDimensionDragPlane,
    validateDimensionHandleDescriptor,
    worldUnitsPerCssPixelAtAnchor,
    type DimensionHandleCamera,
    type DimensionHandleDescriptor,
    type DimensionHandleEndReason,
    type DimensionHandlePointer,
    type DimensionHandleUpdate,
    type ValidDimensionHandleDescriptor,
    type Vec3
} from './dimension-handle';
import { padDraft, validatePad } from './pad-draft';
import { filletDraft, pocketDraft, validatePocket } from './feature-editor-drafts';
import { padDraftWithHandleText, filletDraftWithHandleText, pocketDraftWithHandleText } from './dimension-anchors';

function cameraContext(camera: THREE.PerspectiveCamera | THREE.OrthographicCamera, width = 800, height = 600): DimensionHandleCamera {
    camera.updateMatrixWorld(true);
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
    camera.updateProjectionMatrix();
    const viewProjection = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const ortho = camera as THREE.OrthographicCamera;
    const perspective = camera as THREE.PerspectiveCamera;
    return {
        position: { x: camera.position.x, y: camera.position.y, z: camera.position.z },
        projection: ortho.isOrthographicCamera === true ? 'orthographic' : 'perspective',
        ...(ortho.isOrthographicCamera === true ? { orthoWorldHeight: ortho.top - ortho.bottom } : { fovYDegrees: perspective.fov }),
        viewportWidth: width,
        viewportHeight: height,
        viewProjection: viewProjection.elements
    };
}

function perspectiveCamera(position: Vec3, lookAt: Vec3 = { x: 0, y: 0, z: 0 }, fov = 45): THREE.PerspectiveCamera {
    const camera = new THREE.PerspectiveCamera(fov, 800 / 600, 0.1, 200);
    camera.position.set(position.x, position.y, position.z);
    camera.lookAt(lookAt.x, lookAt.y, lookAt.z);
    camera.updateMatrixWorld(true);
    return camera;
}

function orthographicCamera(position: Vec3, height: number): THREE.OrthographicCamera {
    const camera = new THREE.OrthographicCamera(
        -height * (800 / 600) * 0.5,
        height * (800 / 600) * 0.5,
        height * 0.5,
        -height * 0.5,
        0.1,
        200
    );
    camera.position.set(position.x, position.y, position.z);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld(true);
    return camera;
}

function rayThrough(camera: THREE.Camera, target: Vec3): { origin: Vec3; direction: Vec3 } {
    const origin = { x: camera.position.x, y: camera.position.y, z: camera.position.z };
    const dx = target.x - origin.x;
    const dy = target.y - origin.y;
    const dz = target.z - origin.z;
    const length = Math.hypot(dx, dy, dz);
    return { origin, direction: { x: dx / length, y: dy / length, z: dz / length } };
}

function pointer(pointerId: number, clientX: number, clientY: number, camera?: THREE.Camera, worldTarget?: Vec3): DimensionHandlePointer {
    return {
        pointerId,
        clientX,
        clientY,
        ...(camera !== undefined && worldTarget !== undefined ? { ray: rayThrough(camera, worldTarget) } : {})
    };
}

function fixture(overrides: Partial<ValidDimensionHandleDescriptor> = {}): {
    descriptor: ValidDimensionHandleDescriptor;
    updates: DimensionHandleUpdate[];
    dragging: boolean[];
} {
    const updates: DimensionHandleUpdate[] = [];
    const dragging: boolean[] = [];
    const descriptor: ValidDimensionHandleDescriptor = {
        valid: true,
        editorToken: 'editor-1',
        documentEpoch: 2,
        revision: 3,
        geometryGeneration: 4,
        fieldKind: 'padLength',
        scaling: 'total',
        text: '2',
        callbacks: {
            applyUpdate: (update) => updates.push(update),
            setDragging: (value) => dragging.push(value)
        },
        anchor: { x: 0, y: 0, z: 0 },
        direction: { x: 1, y: 0, z: 0 },
        value: 2,
        label: 'Length',
        unitLabel: 'mm',
        decimals: 2,
        draftDecimals: 2,
        ...overrides
    };
    return { descriptor, updates, dragging };
}

describe('dimension-handle', () => {
    describe('projection and drag geometry', () => {
        it('projects pointer rays onto the camera-facing plane containing the axis', () => {
            const camera = perspectiveCamera({ x: 0, y: 0, z: 10 });
            const anchor = { x: 0, y: 0, z: 0 };
            const direction = { x: 1, y: 0, z: 0 };
            const plane = resolveDimensionDragPlane(anchor, direction, camera.position);
            expect(plane).toBeDefined();
            expect(plane!.normal.z).toBeCloseTo(1, 8);
            expect(plane!.normal.x).toBeCloseTo(0, 8);
            // Axis lies in the plane and the plane faces the camera.
            expect(plane!.normal.x * direction.x + plane!.normal.y * direction.y + plane!.normal.z * direction.z).toBeCloseTo(0, 8);
            expect(
                plane!.normal.x * camera.position.x + plane!.normal.y * camera.position.y + plane!.normal.z * camera.position.z
            ).toBeGreaterThan(0);

            const projected = projectDimensionWorldPoint({ x: 1, y: 0.5, z: 0 }, cameraContext(camera));
            expect(projected.visible).toBe(true);
            const expected = new THREE.Vector3(1, 0.5, 0).project(camera);
            expect(projected.x).toBeCloseTo(((expected.x + 1) / 2) * 800, 6);
            expect(projected.y).toBeCloseTo(((1 - expected.y) / 2) * 600, 6);
        });

        it('computes signed world-axis deltas from a frozen start in ray-plane mode', () => {
            const camera = perspectiveCamera({ x: 0, y: 0, z: 10 });
            const cameraInfo = cameraContext(camera);
            const { descriptor, updates, dragging } = fixture();
            const session = new DimensionHandleSession();
            const start = pointer(7, 100, 100, camera, { x: 0, y: 0, z: 0 });
            const started = session.begin(descriptor, cameraInfo, start);
            expect(started.kind).toBe('started');
            expect(session.activeMode).toBe('ray-plane');
            expect(dragging).toEqual([true]);

            const moved = session.move(pointer(7, 120, 100, camera, { x: 1.5, y: 0, z: 0 }));
            expect(moved.kind).toBe('update');
            if (moved.kind === 'update') {
                expect(moved.update.signedAxisDelta).toBeCloseTo(1.5, 8);
                expect(moved.update.rawValue).toBeCloseTo(3.5, 8);
                expect(moved.update.value).toBeCloseTo(3.5, 8);
                expect(moved.update.text).toBe('3.5');
                expect(moved.update.readout).toBe('3.5 mm');
                expect(moved.update.changed).toBe(true);
            }
            expect(updates).toHaveLength(1);
            expect(updates[0]).toMatchObject({
                editorToken: 'editor-1',
                fieldKind: 'padLength',
                text: '3.5',
                value: 3.5,
                source: 'drag',
                scaling: 'total'
            });
            expect(session.end(7)).toMatchObject({ kind: 'ended', reason: 'pointerup', text: '3.5', value: 3.5, changed: true });
            expect(dragging).toEqual([true, false]);
        });

        it('has no discontinuity across zero, clamps positive and does not accumulate rounding', () => {
            const camera = perspectiveCamera({ x: 0, y: 0, z: 10 });
            const cameraInfo = cameraContext(camera);
            const { descriptor, updates } = fixture({ value: 2 });
            const session = new DimensionHandleSession();
            session.begin(descriptor, cameraInfo, pointer(1, 50, 0, camera, { x: 0, y: 0, z: 0 }));
            const at = (x: number) => {
                const result = session.move(pointer(1, 100 + x * 10, 0, camera, { x, y: 0, z: 0 }));
                if (result.kind !== 'update') {
                    throw new Error(`expected update, got ${result.kind}`);
                }
                return result.update;
            };

            expect(at(-1).rawValue).toBeCloseTo(1, 8);
            const clamped = at(-2.5);
            expect(clamped.rawValue).toBeCloseTo(-0.5, 8);
            expect(clamped.value).toBeCloseTo(0.01, 8);
            expect(clamped.text).toBe('0.01');
            expect(at(-1).value).toBeCloseTo(1, 8);
            const backToStart = at(0);
            expect(backToStart.value).toBeCloseTo(2, 8);
            expect(backToStart.text).toBe('2');

            const updatedDraft = padDraftWithHandleText(padDraft({ length: 2, angle: -5, symmetric: true }), clamped.text);
            expect(validatePad(updatedDraft).ok).toBe(true);
            expect(updatedDraft.angle).toBe('-5');
            expect(updatedDraft.length).toBe('0.01');
            expect(updates.some((update) => update.text === '0.01')).toBe(true);
        });

        it('converts symmetric/two-sided/half-span half-extents into total length deltas', () => {
            expect(dimensionHandleScaleFactor('total')).toBe(1);
            expect(dimensionHandleScaleFactor('half-span')).toBe(2);
            expect(dimensionHandleScaleFactor('symmetric')).toBe(2);
            expect(dimensionHandleScaleFactor('two-sided')).toBe(2);
            expect(dimensionHandleRawValueFromAxisDelta('symmetric', 4, 1.5)).toBe(7);
            expect(dimensionHandleRawValueFromAxisDelta('two-sided', 4, -0.5)).toBe(3);
            expect(dimensionHandleRawValueFromAxisDelta('half-span', 4, 1)).toBe(6);
            expect(dimensionHandleRawValueFromAxisDelta('total', 4, 1)).toBe(5);

            for (const scaling of ['symmetric', 'two-sided', 'half-span'] as const) {
                const camera = perspectiveCamera({ x: 0, y: 0, z: 10 });
                const { descriptor } = fixture({ scaling, value: 4 });
                const session = new DimensionHandleSession();
                session.begin(descriptor, cameraContext(camera), pointer(1, 0, 0, camera, { x: 0, y: 0, z: 0 }));
                const moved = session.move(pointer(1, 10, 0, camera, { x: 1.5, y: 0, z: 0 }));
                expect(moved.kind).toBe('update');
                if (moved.kind === 'update') {
                    expect(moved.update.value).toBeCloseTo(7, 8);
                    expect(moved.update.signedAxisDelta).toBeCloseTo(1.5, 8);
                    expect(moved.update.scaling).toBe(scaling);
                }
                const geometry = dimensionHandleGeometry(descriptor, 7);
                expect(geometry.extent).toBeCloseTo(3.5, 8);
                expect(geometry.handle).toEqual({ x: 3.5, y: 0, z: 0 });
                expect(geometry.mirroredHandle).toEqual({ x: -3.5, y: 0, z: 0 });
            }
        });

        it('honors explicit positive minimums and precision floors consistently', () => {
            expect(dimensionHandleMinimumValue({ decimals: 0, draftDecimals: 0 })).toBe(1);
            expect(dimensionHandleMinimumValue({ decimals: 2, draftDecimals: 2 })).toBe(0.01);
            expect(dimensionHandleMinimumValue({ decimals: 2, draftDecimals: 3, minimum: 0.005 })).toBe(0.005);
            expect(dimensionHandleMinimumValue({ decimals: 2, draftDecimals: 2, minimum: 0.5 })).toBe(0.5);
            expect(clampDimensionHandleValue(-5, { decimals: 2, draftDecimals: 2 })).toBe(0.01);
            expect(clampDimensionHandleValue(0.5, { decimals: 2, draftDecimals: 2, minimum: 0.5 })).toBe(0.5);
            expect(clampDimensionHandleValue(Number.NaN, { decimals: 2, draftDecimals: 2 })).toBe(0.01);
            const draft = pocketDraft({ length: 1, axis: 'z', angle: 15 });
            const clampedText = formatDimensionHandleDraftText(clampDimensionHandleValue(-3, { decimals: 2, draftDecimals: 2 }), 2);
            expect(validatePocket(pocketDraftWithHandleText(draft, clampedText)).ok).toBe(true);
            expect(pocketDraftWithHandleText(draft, clampedText).angle).toBe('15');
        });

        it('falls back to a screen-space ruler for nearly parallel cameras using CSS pixel scale', () => {
            const camera = perspectiveCamera({ x: 0, y: 0, z: 10 }, { x: 0, y: 0, z: 0 }, 45);
            const cameraInfo = cameraContext(camera);
            const axis = { x: 0, y: 0, z: 1 };
            const projected = projectDimensionAxisScreen({ x: 0, y: 0, z: 0 }, axis, cameraInfo);
            expect(projected.tooShort).toBe(true);
            expect(projected.pixels).toBeLessThan(12);
            const units = worldUnitsPerCssPixelAtAnchor(cameraInfo, { x: 0, y: 0, z: 0 });
            expect(units).toBeCloseTo((2 * Math.tan((45 * Math.PI) / 360) * 10) / 600, 8);
            // Off-axis anchors use view-space depth, not radial distance.
            const offAxisUnits = worldUnitsPerCssPixelAtAnchor(cameraInfo, { x: 5, y: 0, z: 0 });
            expect(offAxisUnits).toBeCloseTo((2 * Math.tan((45 * Math.PI) / 360) * 10) / 600, 8);

            const { descriptor } = fixture({ direction: axis, value: 2 });
            const session = new DimensionHandleSession();
            const start = session.begin(descriptor, cameraInfo, { pointerId: 3, clientX: 100, clientY: 100 });
            expect(start.kind).toBe('started');
            expect(session.activeMode).toBe('screen-ruler');
            const moved = session.move({ pointerId: 3, clientX: 100, clientY: 80 });
            expect(moved.kind).toBe('update');
            if (moved.kind === 'update') {
                expect(moved.update.mode).toBe('screen-ruler');
                expect(moved.update.signedAxisDelta).toBeCloseTo(20 * units!, 8);
                expect(moved.update.value).toBeCloseTo(2 + 20 * units!, 8);
            }

            const nearbyCamera = perspectiveCamera({ x: 0.05, y: 0, z: 10 }, { x: 0, y: 0, z: 0 }, 45);
            const nearby = projectDimensionAxisScreen({ x: 0, y: 0, z: 0 }, axis, cameraContext(nearbyCamera));
            expect(nearby.tooShort).toBe(true);

            const ortho = orthographicCamera({ x: 0, y: 0, z: 10 }, 12);
            const orthoInfo = cameraContext(ortho);
            expect(worldUnitsPerCssPixelAtAnchor(orthoInfo, { x: 0, y: 0, z: 0 })).toBeCloseTo(12 / 600, 8);
            const orthoSession = new DimensionHandleSession();
            expect(orthoSession.begin(descriptor, orthoInfo, { pointerId: 4, clientX: 0, clientY: 0 }).kind).toBe('started');
            expect(orthoSession.activeMode).toBe('screen-ruler');
            const orthoUp = orthoSession.move({ pointerId: 4, clientX: 0, clientY: -30 });
            expect(orthoUp).toMatchObject({ kind: 'update' });
            if (orthoUp.kind === 'update') {
                expect(orthoUp.update.signedAxisDelta).toBeCloseTo(30 * (12 / 600), 8);
            }
        });

        it('supports explicit screen-ruler direction and ignores invalid pointer rays in ray-plane mode', () => {
            const camera = perspectiveCamera({ x: 0, y: 0, z: 10 });
            const cameraInfo = cameraContext(camera);
            const { descriptor } = fixture({ direction: { x: 0, y: 0, z: 1 } });
            const session = new DimensionHandleSession();
            expect(
                session.begin(descriptor, cameraInfo, { pointerId: 5, clientX: 0, clientY: 0 }, { screenRulerDirection: { x: 1, y: 0 } })
                    .kind
            ).toBe('started');
            expect(session.activeDrag?.rulerDirection).toEqual({ x: 1, y: 0 });
            expect(session.move({ pointerId: 5, clientX: 25, clientY: 0 })).toMatchObject({
                kind: 'update',
                update: { signedAxisDelta: expect.any(Number) }
            });
            session.end(5);

            const rayPlaneFixture = fixture();
            const rayPlaneSession = new DimensionHandleSession();
            rayPlaneSession.begin(rayPlaneFixture.descriptor, cameraInfo, pointer(6, 0, 0, camera, { x: 0, y: 0, z: 0 }));
            const badRay = {
                pointerId: 6,
                clientX: 10,
                clientY: 0,
                ray: { origin: { x: 0, y: 0, z: 10 }, direction: { x: 0, y: 1, z: 0 } }
            };
            expect(rayPlaneSession.move(badRay)).toMatchObject({ kind: 'ignored', reason: 'invalid-pointer-ray' });
            expect(rayPlaneSession.isDragging).toBe(true);
            rayPlaneSession.invalidate();
        });

        it('projects a unit direction as too short when the camera looks along the axis', () => {
            const camera = perspectiveCamera({ x: 0, y: 0, z: 10 });
            const context = cameraContext(camera);
            const probe = projectDimensionAxisScreen({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, context);
            expect(probe.tooShort).toBe(true);
            expect(probe.screenDirection).toBeUndefined();
            const visible = projectDimensionAxisScreen({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, context);
            expect(visible.tooShort).toBe(false);
            expect(visible.screenDirection?.x).toBeCloseTo(1, 8);
            expect(visible.screenDirection?.y).toBeCloseTo(0, 8);
        });
    });

    describe('units, precision and geometry', () => {
        it('formats mixed units and display/draft precision separately', () => {
            expect(formatDimensionHandleReadout(2.5, 2, 'mm')).toBe('2.5 mm');
            expect(formatDimensionHandleReadout(12.3456, 4, 'cm')).toBe('12.3456 cm');
            expect(formatDimensionHandleReadout(12.3456, 2, 'm')).toBe('12.35 m');
            expect(formatDimensionHandleReadout(12.3456, 2, 'model units')).toBe('12.35 model units');
            expect(formatDimensionHandleReadout(12.3456, 2)).toBe('12.35');
            expect(formatDimensionHandleDraftText(2.5, 4)).toBe('2.5');
            expect(dimensionHandleDecimals({ decimals: 2, draftDecimals: 3 })).toEqual({ display: 2, draft: 3 });
            const { descriptor } = fixture({ decimals: 2, draftDecimals: 3, unitLabel: 'mm', value: 12.3456 });
            const geometry = dimensionHandleGeometry(descriptor);
            expect(geometry.text).toBe('12.346');
            expect(geometry.readout).toBe('12.35 mm');
            expect(geometry.label).toBe('Length 12.35 mm');
            expect(geometry.mirroredHandle).toBeUndefined();
        });

        it('validates descriptors and reports display-state disabled reasons', () => {
            const { descriptor } = fixture();
            expect(validateDimensionHandleDescriptor(descriptor)).toBeUndefined();
            expect(validateDimensionHandleDescriptor({ ...descriptor, anchor: { x: NaN, y: 0, z: 0 } })).toContain('anchor');
            expect(validateDimensionHandleDescriptor({ ...descriptor, direction: { x: 0, y: 0, z: 0 } })).toContain('direction');
            expect(validateDimensionHandleDescriptor({ ...descriptor, value: 0 })).toContain('positive');
            expect(validateDimensionHandleDescriptor({ ...descriptor, editorToken: '' })).toContain('editor token');
            const disabled: DimensionHandleDescriptor = {
                ...descriptor,
                valid: false,
                disabledReason: 'Read only.'
            } as DimensionHandleDescriptor;
            expect(validateDimensionHandleDescriptor(disabled)).toBe('Read only.');
            expect(dimensionHandleViewDisabledReason({ exploded: true })).toBe(DIMENSION_HANDLE_EXPLODED_REASON);
            expect(dimensionHandleViewDisabledReason({ anchorClippedBySection: true })).toBe(DIMENSION_HANDLE_SECTION_CLIPPED_REASON);
            expect(dimensionHandleViewDisabledReason({ anchorBehindCamera: true })).toBe(DIMENSION_HANDLE_BEHIND_CAMERA_REASON);
            expect(dimensionHandleViewDisabledReason({})).toBeUndefined();
            expect(dimensionHandleDisplayedExtent('total', 5)).toBe(5);
            expect(dimensionHandleDisplayedExtent('two-sided', 5)).toBe(2.5);
        });
    });

    describe('pointer lifecycle, restoration and invalidation', () => {
        it('restores the exact pre-drag text on Escape cancellation', () => {
            const camera = perspectiveCamera({ x: 0, y: 0, z: 10 });
            const context = cameraContext(camera);
            const { descriptor, updates, dragging } = fixture({ text: '02.500', value: 2.5 });
            const session = new DimensionHandleSession();
            session.begin(descriptor, context, pointer(1, 0, 0, camera, { x: 0, y: 0, z: 0 }));
            const moved = session.move(pointer(1, 20, 0, camera, { x: 1, y: 0, z: 0 }));
            expect(moved.kind).toBe('update');
            expect(updates[updates.length - 1].text).toBe('3.5');
            const cancelled = session.cancel(1);
            expect(cancelled).toEqual({ kind: 'cancelled', restoredText: '02.500', changed: true });
            expect(updates[updates.length - 1]).toMatchObject({
                text: '02.500',
                value: 2.5,
                source: 'escape-restore'
            });
            expect(dragging).toEqual([true, false]);
            expect(session.isDragging).toBe(false);
            expect(session.move(pointer(1, 30, 0, camera, { x: 2, y: 0, z: 0 }))).toMatchObject({
                kind: 'ignored',
                reason: 'not-dragging'
            });
            expect(session.cancel(1)).toMatchObject({ kind: 'ignored', reason: 'not-dragging' });

            const noMove = fixture({ text: ' 2.50 ', value: 2.5 });
            const noMoveSession = new DimensionHandleSession();
            noMoveSession.begin(noMove.descriptor, context, pointer(2, 0, 0, camera, { x: 0, y: 0, z: 0 }));
            expect(noMoveSession.cancel(2)).toEqual({ kind: 'cancelled', restoredText: ' 2.50 ', changed: false });
            expect(noMove.updates).toHaveLength(0);

            // Partial numeric text before pointer-down is restored verbatim.
            const partial = fixture({ text: '2.', value: 2 });
            const partialSession = new DimensionHandleSession();
            partialSession.begin(partial.descriptor, context, pointer(3, 0, 0, camera, { x: 0, y: 0, z: 0 }));
            partialSession.move(pointer(3, 20, 0, camera, { x: 1, y: 0, z: 0 }));
            expect(partialSession.cancel(3)).toEqual({ kind: 'cancelled', restoredText: '2.', changed: true });
            expect(partial.updates[partial.updates.length - 1]).toMatchObject({
                text: '2.',
                value: 2,
                source: 'escape-restore'
            });
            expect(partial.dragging).toEqual([true, false]);
        });

        it('ignores duplicate/foreign pointer events and clears on lost capture', () => {
            const camera = perspectiveCamera({ x: 0, y: 0, z: 10 });
            const context = cameraContext(camera);
            const { descriptor, updates, dragging } = fixture();
            const session = new DimensionHandleSession();
            expect(session.begin(descriptor, context, pointer(1, 0, 0, camera, { x: 0, y: 0, z: 0 })).kind).toBe('started');
            expect(session.begin(descriptor, context, pointer(1, 0, 0, camera, { x: 0, y: 0, z: 0 }))).toEqual({
                kind: 'ignored',
                reason: 'already-dragging'
            });
            expect(dragging).toEqual([true]);
            expect(session.move(pointer(2, 10, 0, camera, { x: 1, y: 0, z: 0 }))).toEqual({
                kind: 'ignored',
                reason: 'pointer-mismatch'
            });
            expect(session.move(pointer(1, 0, 0, camera, { x: 1, y: 0, z: 0 }))).toEqual({
                kind: 'ignored',
                reason: 'duplicate-pointer'
            });
            const update = session.move(pointer(1, 10, 0, camera, { x: 1, y: 0, z: 0 }));
            expect(update.kind).toBe('update');
            expect(updates).toHaveLength(1);
            expect(session.move(pointer(1, 10, 0, camera, { x: 2, y: 0, z: 0 }))).toEqual({
                kind: 'ignored',
                reason: 'duplicate-pointer'
            });
            expect(updates).toHaveLength(1);
            expect(session.end(2)).toEqual({ kind: 'ignored', reason: 'pointer-mismatch' });
            expect(session.lostCapture(2)).toEqual({ kind: 'ignored', reason: 'pointer-mismatch' });
            const lost = session.lostCapture(1);
            expect(lost).toMatchObject({ kind: 'ended', reason: 'lost-capture' satisfies DimensionHandleEndReason, text: '3', value: 3 });
            expect(dragging).toEqual([true, false]);
            expect(updates).toHaveLength(1);
            expect(session.lostCapture(1)).toEqual({ kind: 'ignored', reason: 'not-dragging' });
            expect(session.end(1)).toEqual({ kind: 'ignored', reason: 'not-dragging' });
        });

        it('clears on blur/editor close and supports session invalidation', () => {
            const camera = perspectiveCamera({ x: 0, y: 0, z: 10 });
            const context = cameraContext(camera);
            for (const reason of ['blur', 'editor-close'] as const) {
                const { descriptor, dragging } = fixture();
                const session = new DimensionHandleSession();
                session.begin(descriptor, cameraContext(camera), pointer(1, 0, 0, camera, { x: 0, y: 0, z: 0 }));
                const result = reason === 'blur' ? session.blur() : session.editorClose();
                expect(result).toMatchObject({ kind: 'ended', reason });
                expect(dragging).toEqual([true, false]);
                expect(session.isDragging).toBe(false);
            }
            const { descriptor, dragging } = fixture();
            const session = new DimensionHandleSession();
            expect(session.invalidate()).toBe(false);
            session.begin(descriptor, context, pointer(1, 0, 0, camera, { x: 0, y: 0, z: 0 }));
            expect(session.invalidate()).toBe(true);
            expect(dragging).toEqual([true, false]);
            expect(session.invalidate()).toBe(false);
        });

        it('invalidates stale identity/token on begin, move and cancel', () => {
            const camera = perspectiveCamera({ x: 0, y: 0, z: 10 });
            const context = cameraContext(camera);
            const { descriptor, updates, dragging } = fixture();
            const identity = dimensionHandleIdentityOf(descriptor);
            expect(isDimensionHandleIdentityCurrent(identity, identity)).toBe(true);
            expect(isDimensionHandleIdentityCurrent(identity, { ...identity, revision: 99 })).toBe(false);
            expect(isDimensionHandleIdentityCurrent(identity, undefined)).toBe(false);

            const session = new DimensionHandleSession();
            expect(
                session.begin(descriptor, context, pointer(1, 0, 0, camera, { x: 0, y: 0, z: 0 }), {}, { ...identity, revision: 9 })
            ).toEqual({
                kind: 'ignored',
                reason: 'stale-token'
            });
            session.begin(descriptor, context, pointer(1, 0, 0, camera, { x: 0, y: 0, z: 0 }), {}, identity);
            expect(dragging).toEqual([true]);
            const stale = session.move(pointer(1, 10, 0, camera, { x: 1, y: 0, z: 0 }), { ...identity, geometryGeneration: 99 });
            expect(stale).toEqual({ kind: 'stale', reason: 'stale-token' });
            expect(session.isDragging).toBe(false);
            expect(dragging).toEqual([true, false]);
            expect(updates).toHaveLength(0);

            session.begin(descriptor, context, pointer(1, 0, 0, camera, { x: 0, y: 0, z: 0 }), {}, identity);
            session.move(pointer(1, 10, 0, camera, { x: 1, y: 0, z: 0 }), identity);
            const cancelledStale = session.cancel(1, { ...identity, editorToken: 'other-editor' });
            expect(cancelledStale).toEqual({ kind: 'ignored', reason: 'stale-token' });
            expect(session.isDragging).toBe(false);
            expect(dragging).toEqual([true, false, true, false]);
            expect(updates).toHaveLength(1);
        });

        it('gates late preview results with monotonic stamp tokens', () => {
            const { descriptor } = fixture({ text: '2' });
            const gate = new DimensionHandlePreviewGate();
            const first = gate.stamp(descriptor, '2');
            expect(gate.isCurrent(first)).toBe(true);
            const second = gate.stamp(descriptor, '3');
            expect(gate.isCurrent(first)).toBe(false);
            expect(gate.isCurrent(second)).toBe(true);
            expect(gate.isCurrent(second, false)).toBe(false);
            const changedIdentity = gate.stamp({ ...descriptor, geometryGeneration: 5 }, '3');
            expect(gate.isCurrent(second)).toBe(false);
            expect(gate.isCurrent(changedIdentity)).toBe(true);
            gate.invalidate();
            expect(gate.isCurrent(changedIdentity)).toBe(false);
            expect(gate.currentStamp).toBeUndefined();
            const after = gate.stamp(descriptor, '3');
            expect(after.gateToken).toBeGreaterThan(changedIdentity.gateToken);
            expect(gate.isCurrent(after)).toBe(true);
        });

        it('rejects a late preview from an older drag frame after newer input', async () => {
            const { descriptor } = fixture({ text: '2' });
            const gate = new DimensionHandlePreviewGate();
            let resolveOldPreview: ((value: string) => void) | undefined;
            const oldPreview = new Promise<string>((resolve) => {
                resolveOldPreview = resolve;
            });
            const first = gate.stamp(descriptor, '2');
            let applied: string | undefined;
            const applying = oldPreview.then((result) => {
                if (gate.isCurrent(first)) {
                    applied = result;
                }
            });
            // Newer draft input arrives before the older debounced preview resolves.
            const second = gate.stamp(descriptor, '3');
            expect(gate.isCurrent(first)).toBe(false);
            expect(gate.isCurrent(second)).toBe(true);
            resolveOldPreview?.('old-preview');
            await applying;
            expect(applied).toBeUndefined();
            const third = gate.stamp(descriptor, '4');
            if (gate.isCurrent(third)) {
                applied = 'new-preview';
            }
            expect(applied).toBe('new-preview');
        });

        it('keeps taper/edges unchanged when updates route through draft helpers', () => {
            const pad = padDraft({ length: 3, angle: -4.5, symmetric: true, twoSided: false, end: 'blind' });
            const updatedPad = padDraftWithHandleText(pad, '4.25');
            expect(updatedPad).toEqual({ ...pad, length: '4.25' });
            expect(updatedPad.angle).toBe('-4.5');
            const pocket = pocketDraft({ length: 2, axis: 'x', angle: 12, symmetric: true });
            expect(pocketDraftWithHandleText(pocket, '5')).toEqual({ ...pocket, length: '5' });
            const fillet = filletDraft({
                edges: [
                    {
                        featureId: 'base',
                        kind: 'edge',
                        fingerprint: { curveType: 'line', length: 4, start: [0, 0, 0], end: [4, 0, 0] }
                    }
                ],
                radius: 1
            });
            const updatedFillet = filletDraftWithHandleText(fillet, '0.75');
            expect(updatedFillet.radius).toBe('0.75');
            expect(updatedFillet.edges).toBe(fillet.edges);
            expect(updatedFillet.tangentChain).toBe(fillet.tangentChain);
        });
    });

    it('uses ray-plane mode only when the axis projects enough and the pointer ray hits the plane', () => {
        const camera = perspectiveCamera({ x: 0, y: 0, z: 10 });
        const context = cameraContext(camera);
        const { descriptor } = fixture();
        const noRaySession = new DimensionHandleSession();
        const result = noRaySession.begin(descriptor, context, { pointerId: 1, clientX: 0, clientY: 0 });
        expect(result).toEqual({ kind: 'ignored', reason: 'invalid-pointer' });
        expect(noRaySession.isDragging).toBe(false);

        const parallelDescriptor = fixture({ direction: { x: 0, y: 0, z: 1 } }).descriptor;
        const rulerSession = new DimensionHandleSession();
        expect(rulerSession.begin(parallelDescriptor, context, { pointerId: 1, clientX: 0, clientY: 0 }).kind).toBe('started');
        expect(rulerSession.activeMode).toBe('screen-ruler');

        const invalidCamera: DimensionHandleCamera = { ...context, projection: 'perspective', fovYDegrees: 0 };
        const unavailable = new DimensionHandleSession().begin(descriptor, invalidCamera, { pointerId: 1, clientX: 0, clientY: 0 });
        expect(unavailable).toMatchObject({ kind: 'unavailable' });
    });
});
