// *****************************************************************************
// Copyright (C) 2024 NukeHub and others.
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

import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlanegcsSketchSolver, type SketchArc, type SketchCircle, type SketchLine, type SketchPoint } from '../../common/sketch-solver';
import { SketchSession, type SketchTool } from './sketch-session';
import {
    createPlacementDraft,
    resolvePlacement,
    setPlacementFieldText,
    updatePlacementQuadrant,
    type PlacementDraft,
    type PlacementFieldKey,
    type PlacementToolKind
} from './placement-dimensions';
import { SketchModeController } from './sketch-mode-controller';
import { sketchToWorld, type Point2 } from './sketch-math';

// Use a file path for Node in place of the browser bundle's data URL.
vi.mock('./planegcs-wasm-url', () => ({
    getPlanegcsWasmUrl: () => require.resolve('@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm')
}));

async function makeSession(tool: SketchTool, inheritedParameters?: Record<string, number>): Promise<SketchSession> {
    const solver = await PlanegcsSketchSolver.create();
    const session = await SketchSession.create(solver, {
        id: 'sketch-placement',
        name: 'Placement Sketch',
        datumId: 'xy',
        snap: { radius: 0.25, gridPitch: 1 },
        inheritedParameters
    });
    session.setSnapEnabled(false);
    session.setTool(tool);
    return session;
}

function setFields(draft: PlacementDraft, fields: Partial<Record<PlacementFieldKey, string>>): PlacementDraft {
    let next = draft;
    for (const [key, text] of Object.entries(fields)) {
        if (text !== undefined) {
            next = setPlacementFieldText(next, key as PlacementFieldKey, text);
        }
    }
    return next;
}

function toolKindForSession(session: SketchSession): PlacementToolKind {
    const anchor = session.getPlacementAnchor();
    if (anchor === undefined) {
        throw new Error('no placement anchor');
    }
    if (anchor.tool === 'rectangle') {
        return `rectangle-${anchor.rectangleMode ?? 'corner'}` as PlacementToolKind;
    }
    return anchor.tool;
}

function resolveForSession(
    session: SketchSession,
    pointer: Point2,
    fields: Partial<Record<PlacementFieldKey, string>>
): ReturnType<typeof resolvePlacement> {
    const anchor = session.getPlacementAnchor();
    if (anchor === undefined) {
        throw new Error('no placement anchor');
    }
    let draft = createPlacementDraft(toolKindForSession(session), anchor.point);
    draft = updatePlacementQuadrant(draft, pointer);
    draft = setFields(draft, fields);
    return resolvePlacement(draft, pointer, session.getAllParameters(), {
        autoConstraintAngleThresholdDeg: session.getAutoConstraintAngleThresholdDeg()
    });
}

async function commitTyped(
    session: SketchSession,
    pointer: Point2,
    fields: Partial<Record<PlacementFieldKey, string>>
): Promise<ReturnType<typeof resolvePlacement>['request']> {
    const resolution = resolveForSession(session, pointer, fields);
    expect(resolution.valid).toBe(true);
    const result = await session.commitPlacement(resolution.request);
    expect(result.success).toBe(true);
    return resolution.request;
}

function solvedBounds(
    session: SketchSession,
    includePrimitive?: (primitive: SketchSession['getPrimitives'] extends () => Array<infer P> ? P : never) => boolean
): { minX: number; minY: number; maxX: number; maxY: number } | undefined {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const include = (x: number, y: number): void => {
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
    };
    for (const primitive of session.getPrimitives()) {
        if (includePrimitive !== undefined && !includePrimitive(primitive)) {
            continue;
        }
        if (primitive.type === 'point') {
            include(primitive.x, primitive.y);
        } else if (primitive.type === 'line') {
            const a = session.getPrimitive(primitive.p1Id) as SketchPoint | undefined;
            const b = session.getPrimitive(primitive.p2Id) as SketchPoint | undefined;
            if (a && b) {
                include(a.x, a.y);
                include(b.x, b.y);
            }
        } else if (primitive.type === 'arc' || primitive.type === 'circle') {
            const center = session.getPrimitive(primitive.centerId) as SketchPoint | undefined;
            if (center) {
                include(center.x - primitive.radius, center.y - primitive.radius);
                include(center.x + primitive.radius, center.y + primitive.radius);
            }
        }
    }
    return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : undefined;
}

function lineById(session: SketchSession): SketchLine {
    const line = session.getPrimitives().find((primitive) => primitive.type === 'line');
    if (line?.type !== 'line') {
        throw new Error('expected a line');
    }
    return line;
}

function pointOf(session: SketchSession, id: string): SketchPoint {
    const point = session.getPrimitive(id);
    if (point?.type !== 'point') {
        throw new Error(`expected point ${id}`);
    }
    return point;
}

describe('SketchSession typed placement', () => {
    it('solves a 30 x 10 corner rectangle with driving spans, round-trips it, and drives width through a named parameter', async () => {
        const session = await makeSession('rectangle', { W: 30 });
        await session.click({ x: 2, y: 4 });
        expect(session.getPlacementAnchor()?.point).toEqual({ x: 2, y: 4 });
        const request = await commitTyped(session, { x: 32, y: 14 }, { width: 'W', height: '10' });
        expect(request.width).toEqual({ value: 'W', resolved: 30, parameter: 'W' });
        expect(session.isInProgress()).toBe(false);
        const bounds = solvedBounds(session)!;
        expect(bounds.minX).toBeCloseTo(2, 8);
        expect(bounds.maxX).toBeCloseTo(32, 8);
        expect(bounds.minY).toBeCloseTo(4, 8);
        expect(bounds.maxY).toBeCloseTo(14, 8);
        expect(session.getPrimitives().filter((primitive) => primitive.type === 'line')).toHaveLength(4);
        expect(session.getPrimitives().filter((primitive) => primitive.type === 'point')).toHaveLength(4);
        expect(session.getConstraints().filter((constraint) => constraint.kind === 'horizontal')).toHaveLength(2);
        expect(session.getConstraints().filter((constraint) => constraint.kind === 'vertical')).toHaveLength(2);
        expect(session.getStatus().conflicting).toHaveLength(0);
        const dimensions = session.getDimensions();
        expect(dimensions).toHaveLength(2);
        expect(dimensions.map((dimension) => dimension.kind).sort()).toEqual(['distanceH', 'distanceV']);
        expect(dimensions.map((dimension) => dimension.value).sort((a, b) => a - b)).toEqual([10, 30]);
        const widthDimension = dimensions.find((dimension) => dimension.kind === 'distanceH')!;
        expect(widthDimension.parameter).toBe('W');
        const heightDimension = dimensions.find((dimension) => dimension.kind === 'distanceV')!;
        expect(heightDimension.parameter).toBeUndefined();

        const def = session.toSketchDef();
        expect(def.dimensions?.find((dimension) => dimension.id === widthDimension.id)?.parameter).toBe('W');
        expect(def.parameters).toEqual({});
        const widthConstraint = def.constraints.find((constraint) => constraint.id === widthDimension.constraintId) as Record<
            string,
            unknown
        >;
        expect(widthConstraint.difference).toBe('W');
        expect(session.validateDocument().valid).toBe(true);

        const solver = await PlanegcsSketchSolver.create();
        const reopened = await SketchSession.fromSketchDef(def, solver, { inheritedParameters: { W: 30 } });
        const reopenedBounds = solvedBounds(reopened)!;
        expect(reopenedBounds.maxX - reopenedBounds.minX).toBeCloseTo(30, 8);
        expect(reopenedBounds.maxY - reopenedBounds.minY).toBeCloseTo(10, 8);
        const update = await reopened.setParameter('W', 40);
        expect(update.success).toBe(true);
        const widened = solvedBounds(reopened)!;
        expect(widened.maxX - widened.minX).toBeCloseTo(40, 8);
        expect(widened.maxY - widened.minY).toBeCloseTo(10, 8);
        expect(reopened.getDimensions().find((dimension) => dimension.kind === 'distanceH')?.parameter).toBe('W');
        reopened.destroy();
    });

    it('solves center rectangles at center +/- half spans with dimensions across full edges', async () => {
        const session = await makeSession('rectangle');
        session.cycleMode();
        expect(session.getRectangleMode()).toBe('center');
        await session.click({ x: 2, y: 4 });
        await commitTyped(session, { x: 20, y: 20 }, { width: '30', height: '10' });
        const bounds = solvedBounds(session)!;
        expect(bounds.minX).toBeCloseTo(-13, 8);
        expect(bounds.maxX).toBeCloseTo(17, 8);
        expect(bounds.minY).toBeCloseTo(-1, 8);
        expect(bounds.maxY).toBeCloseTo(9, 8);
        expect((bounds.minX + bounds.maxX) / 2).toBeCloseTo(2, 8);
        expect((bounds.minY + bounds.maxY) / 2).toBeCloseTo(4, 8);
        expect(session.getPrimitives().filter((primitive) => primitive.type === 'point')).toHaveLength(4);
        const dimensions = session.getDimensions();
        expect(dimensions).toHaveLength(2);
        expect(dimensions.map((dimension) => dimension.value).sort((a, b) => a - b)).toEqual([10, 30]);
        expect(dimensions.map((dimension) => dimension.kind).sort()).toEqual(['distanceH', 'distanceV']);
        expect(session.getStatus().conflicting).toHaveLength(0);

        const solver = await PlanegcsSketchSolver.create();
        const reopened = await SketchSession.fromSketchDef(session.toSketchDef(), solver);
        const reopenedBounds = solvedBounds(reopened)!;
        expect((reopenedBounds.minX + reopenedBounds.maxX) / 2).toBeCloseTo(2, 8);
        expect((reopenedBounds.minY + reopenedBounds.maxY) / 2).toBeCloseTo(4, 8);
        expect(reopenedBounds.maxX - reopenedBounds.minX).toBeCloseTo(30, 8);
        expect(reopenedBounds.maxY - reopenedBounds.minY).toBeCloseTo(10, 8);
        reopened.destroy();
    });

    it('solves rounded rectangles with outer spans validated against the full extents', async () => {
        const session = await makeSession('rectangle');
        session.cycleMode();
        session.cycleMode();
        expect(session.getRectangleMode()).toBe('rounded');
        await session.click({ x: 2, y: 4 });
        await commitTyped(session, { x: 32, y: 14 }, { width: '30', height: '10' });
        const arcs = session
            .getPrimitives()
            .filter((primitive): primitive is SketchArc & { construction: boolean } => primitive.type === 'arc');
        expect(arcs).toHaveLength(4);
        for (const arc of arcs) {
            expect(arc.radius).toBeCloseTo(2, 6);
        }
        const bounds = solvedBounds(session)!;
        expect(bounds.minX).toBeCloseTo(2, 6);
        expect(bounds.maxX).toBeCloseTo(32, 6);
        expect(bounds.minY).toBeCloseTo(4, 6);
        expect(bounds.maxY).toBeCloseTo(14, 6);
        expect(session.getStatus().conflicting).toHaveLength(0);
        const dimensions = session.getDimensions();
        expect(dimensions.filter((dimension) => dimension.kind === 'distanceH')).toHaveLength(1);
        expect(dimensions.filter((dimension) => dimension.kind === 'distanceV')).toHaveLength(1);
        expect(dimensions.filter((dimension) => dimension.kind === 'radius')).toHaveLength(4);
        expect(dimensions.find((dimension) => dimension.kind === 'distanceH')?.value).toBeCloseTo(30, 6);
        expect(dimensions.find((dimension) => dimension.kind === 'distanceV')?.value).toBeCloseTo(10, 6);
        expect(session.validateDocument().valid).toBe(true);

        const solver = await PlanegcsSketchSolver.create();
        const reopened = await SketchSession.fromSketchDef(session.toSketchDef(), solver);
        const reopenedBounds = solvedBounds(reopened)!;
        expect(reopenedBounds.maxX - reopenedBounds.minX).toBeCloseTo(30, 6);
        expect(reopenedBounds.maxY - reopenedBounds.minY).toBeCloseTo(10, 6);
        expect(reopened.getStatus().conflicting).toHaveLength(0);
        reopened.destroy();
    });

    it('keeps typed line length driving and typed angle placement-only without a synthetic constraint', async () => {
        let session = await makeSession('line');
        await session.click({ x: 2, y: 4 });
        await commitTyped(session, { x: 30, y: 10 }, { length: '30', angle: '0' });
        let line = lineById(session);
        let p1 = pointOf(session, line.p1Id);
        let p2 = pointOf(session, line.p2Id);
        expect(p1.x).toBeCloseTo(2, 8);
        expect(p1.y).toBeCloseTo(4, 8);
        expect(p2.x).toBeCloseTo(32, 8);
        expect(p2.y).toBeCloseTo(4, 8);
        expect(session.getConstraints().map((constraint) => constraint.kind)).toContain('horizontal');
        expect(session.getDimensions()).toHaveLength(1);
        expect(session.getDimensions()[0]).toMatchObject({ kind: 'distance', value: 30 });
        expect(session.getConstraints().some((constraint) => constraint.kind === 'angle')).toBe(false);
        session.destroy();

        // Vertical line: vertical auto constraint; length driving.
        session = await makeSession('line');
        await session.click({ x: 2, y: 4 });
        await commitTyped(session, { x: 10, y: 10 }, { length: '5', angle: '90' });
        line = lineById(session);
        p1 = pointOf(session, line.p1Id);
        p2 = pointOf(session, line.p2Id);
        expect(p2.x).toBeCloseTo(2, 8);
        expect(p2.y).toBeCloseTo(9, 8);
        expect(session.getConstraints().map((constraint) => constraint.kind)).toContain('vertical');
        expect(session.getDimensions()).toHaveLength(1);
        session.destroy();

        // Oblique angle inside the 5 degree auto threshold must skip horizontal/vertical inference.
        session = await makeSession('line');
        await session.click({ x: 2, y: 4 });
        await commitTyped(session, { x: 12, y: 4.5 }, { length: '10', angle: '2' });
        line = lineById(session);
        p1 = pointOf(session, line.p1Id);
        p2 = pointOf(session, line.p2Id);
        const expectedX = 2 + 10 * Math.cos((2 * Math.PI) / 180);
        const expectedY = 4 + 10 * Math.sin((2 * Math.PI) / 180);
        expect(p1.x).toBeCloseTo(2, 8);
        expect(p1.y).toBeCloseTo(4, 8);
        expect(p2.x).toBeCloseTo(expectedX, 8);
        expect(p2.y).toBeCloseTo(expectedY, 8);
        expect(session.getConstraints().some((constraint) => constraint.kind === 'horizontal')).toBe(false);
        expect(session.getConstraints().some((constraint) => constraint.kind === 'vertical')).toBe(false);
        expect(session.getConstraints().some((constraint) => constraint.kind === 'angle')).toBe(false);
        expect(session.getDimensions()).toHaveLength(1);
        expect(session.getDimensions()[0].kind).toBe('distance');
        const def = session.toSketchDef();
        expect(def.constraints.some((constraint) => constraint.type === 'l2l_angle_ll')).toBe(false);
        const solver = await PlanegcsSketchSolver.create();
        const reopened = await SketchSession.fromSketchDef(def, solver);
        const reopenedLine = lineById(reopened);
        const reopenedP2 = pointOf(reopened, reopenedLine.p2Id);
        expect(reopenedP2.x).toBeCloseTo(expectedX, 8);
        expect(reopenedP2.y).toBeCloseTo(expectedY, 8);
        reopened.destroy();
        session.destroy();
    });

    it('solves circle radius and preserves a snapped fixed center', async () => {
        const session = await makeSession('point');
        session.setSnapEnabled(true);
        await session.click({ x: 5, y: 5 });
        const existingPoint = session.getPrimitives().find((primitive) => primitive.type === 'point') as SketchPoint;
        await session.addConstraint('fix', [existingPoint.id]);
        session.setTool('circle');
        await session.click({ x: 5.05, y: 5.05 });
        const anchor = session.getPlacementAnchor()!;
        expect(anchor.point.x).toBeCloseTo(5, 6);
        expect(anchor.point.y).toBeCloseTo(5, 6);
        expect(session.getConstraints().some((constraint) => constraint.kind === 'coincident')).toBe(true);
        await commitTyped(session, { x: 15, y: 5 }, { radius: '10' });
        const circle = session
            .getPrimitives()
            .find((primitive): primitive is SketchCircle & { construction: boolean } => primitive.type === 'circle')!;
        expect(circle.radius).toBeCloseTo(10, 8);
        const center = pointOf(session, circle.centerId);
        expect(center.x).toBeCloseTo(5, 8);
        expect(center.y).toBeCloseTo(5, 8);
        const fixed = pointOf(session, existingPoint.id);
        expect(fixed.x).toBeCloseTo(5, 8);
        expect(fixed.y).toBeCloseTo(5, 8);
        expect(session.getDimensions()).toHaveLength(1);
        expect(session.getDimensions()[0]).toMatchObject({ kind: 'radius', value: 10 });
        expect(session.getStatus().conflicting).toHaveLength(0);

        const solver = await PlanegcsSketchSolver.create();
        const reopened = await SketchSession.fromSketchDef(session.toSketchDef(), solver);
        const reopenedCircle = reopened
            .getPrimitives()
            .find((primitive): primitive is SketchCircle & { construction: boolean } => primitive.type === 'circle')!;
        expect(reopenedCircle.radius).toBeCloseTo(10, 8);
        reopened.destroy();
    });

    it('keeps a snapped fixed first corner for a rectangle and honors swapped quadrants and partial locks', async () => {
        const session = await makeSession('point');
        session.setSnapEnabled(true);
        await session.click({ x: 2, y: 4 });
        const fixedPoint = session.getPrimitives().find((primitive) => primitive.type === 'point') as SketchPoint;
        await session.addConstraint('fix', [fixedPoint.id]);
        session.setTool('rectangle');
        await session.click({ x: 2.05, y: 4.05 });
        const anchor = session.getPlacementAnchor()!;
        expect(anchor.point.x).toBeCloseTo(2, 6);
        expect(anchor.point.y).toBeCloseTo(4, 6);
        expect(session.getConstraints().some((constraint) => constraint.kind === 'coincident')).toBe(true);
        await commitTyped(session, { x: 12, y: 9 }, { width: '30', height: '10' });
        const fixed = pointOf(session, fixedPoint.id);
        expect(fixed.x).toBeCloseTo(2, 8);
        expect(fixed.y).toBeCloseTo(4, 8);
        let bounds = solvedBounds(session)!;
        expect(bounds.minX).toBeCloseTo(2, 8);
        expect(bounds.maxX).toBeCloseTo(32, 8);
        expect(bounds.minY).toBeCloseTo(4, 8);
        expect(bounds.maxY).toBeCloseTo(14, 8);
        expect(session.getStatus().conflicting).toHaveLength(0);
        session.destroy();

        // Swapped quadrant with positive driving spans.
        const swapped = await makeSession('rectangle');
        await swapped.click({ x: 2, y: 4 });
        await commitTyped(swapped, { x: -10, y: -10 }, { width: '30', height: '10' });
        bounds = solvedBounds(swapped)!;
        expect(bounds.minX).toBeCloseTo(-28, 8);
        expect(bounds.maxX).toBeCloseTo(2, 8);
        expect(bounds.minY).toBeCloseTo(-6, 8);
        expect(bounds.maxY).toBeCloseTo(4, 8);
        expect(
            swapped
                .getDimensions()
                .map((dimension) => dimension.value)
                .sort((a, b) => a - b)
        ).toEqual([10, 30]);
        expect(swapped.getStatus().conflicting).toHaveLength(0);
        swapped.destroy();

        // Only width locked: height comes from the pointer and no extra dimension is created.
        const partial = await makeSession('rectangle');
        await partial.click({ x: 2, y: 4 });
        await commitTyped(partial, { x: -8, y: 9 }, { width: '30' });
        bounds = solvedBounds(partial)!;
        expect(bounds.minX).toBeCloseTo(-28, 8);
        expect(bounds.maxX).toBeCloseTo(2, 8);
        expect(bounds.minY).toBeCloseTo(4, 8);
        expect(bounds.maxY).toBeCloseTo(9, 8);
        expect(partial.getDimensions()).toHaveLength(1);
        expect(partial.getDimensions()[0]).toMatchObject({ kind: 'distanceH', value: 30 });
        partial.destroy();
    });

    it('keeps a snapped fixed line start while applying length and placement angle', async () => {
        const session = await makeSession('point');
        session.setSnapEnabled(true);
        await session.click({ x: 0, y: 0 });
        const fixedPoint = session.getPrimitives().find((primitive) => primitive.type === 'point') as SketchPoint;
        await session.addConstraint('fix', [fixedPoint.id]);
        session.setTool('line');
        await session.click({ x: 0.04, y: 0.04 });
        expect(session.getPlacementAnchor()?.point.x).toBeCloseTo(0, 6);
        expect(session.getPlacementAnchor()?.point.y).toBeCloseTo(0, 6);
        await commitTyped(session, { x: 10, y: 0 }, { length: '10', angle: '0' });
        const fixed = pointOf(session, fixedPoint.id);
        expect(fixed.x).toBeCloseTo(0, 8);
        expect(fixed.y).toBeCloseTo(0, 8);
        const line = lineById(session);
        const p2 = pointOf(session, line.p2Id);
        expect(p2.x).toBeCloseTo(10, 8);
        expect(p2.y).toBeCloseTo(0, 8);
        expect(session.getDimensions()).toHaveLength(1);
        expect(session.getStatus().conflicting).toHaveLength(0);
    });

    it('rolls back partial mutation and async solver failures while keeping the staged anchor editable', async () => {
        const session = await makeSession('rectangle');
        await session.click({ x: 2, y: 4 });
        const beforeIds = session.getPrimitiveIds();
        const beforeConstraints = session.getConstraints().length;
        const resolution = resolveForSession(session, { x: 32, y: 14 }, { width: '30', height: '10' });
        expect(resolution.valid).toBe(true);
        const addConstraintSpy = vi.spyOn(session, 'addConstraint').mockResolvedValueOnce({
            success: false,
            error: 'Synthetic constraint failure'
        });
        const failed = await session.commitPlacement(resolution.request);
        expect(failed.success).toBe(false);
        expect(failed.error).toContain('Synthetic constraint failure');
        expect(session.getPlacementAnchor()).toBeDefined();
        expect(session.isInProgress()).toBe(true);
        expect(session.getPrimitiveIds()).toEqual(beforeIds);
        expect(session.getConstraints()).toHaveLength(beforeConstraints);
        expect(session.getDimensions()).toHaveLength(0);
        expect(session.getStatus().hintKind).toBe('warning');
        addConstraintSpy.mockRestore();
        const retried = await session.commitPlacement(resolution.request);
        expect(retried.success).toBe(true);
        expect(session.isInProgress()).toBe(false);
        expect(session.getDimensions()).toHaveLength(2);
        session.destroy();

        // Async solver rejection during the gesture is rolled back through the snapshot.
        const realSolver = await PlanegcsSketchSolver.create();
        let failNextSolve = false;
        const failingSolver = new Proxy(realSolver, {
            get(target, property) {
                if (property === 'solve') {
                    return async () => {
                        if (failNextSolve) {
                            failNextSolve = false;
                            throw new Error('Synthetic solver failure');
                        }
                        return target.solve();
                    };
                }
                const value = Reflect.get(target, property, target);
                return typeof value === 'function' ? value.bind(target) : value;
            }
        }) as unknown as PlanegcsSketchSolver;
        const asyncSession = await SketchSession.create(failingSolver, {
            id: 'async-placement',
            name: 'Async',
            datumId: 'xy',
            snap: { radius: 0.25, gridPitch: 1 }
        });
        asyncSession.setSnapEnabled(false);
        asyncSession.setTool('line');
        await asyncSession.click({ x: 1, y: 1 });
        const anchorIds = asyncSession.getPrimitiveIds();
        const asyncResolution = resolveForSession(asyncSession, { x: 1, y: 11 }, { length: '10', angle: '90' });
        expect(asyncResolution.valid).toBe(true);
        failNextSolve = true;
        const asyncFailed = await asyncSession.commitPlacement(asyncResolution.request);
        expect(asyncFailed.success).toBe(false);
        expect(asyncFailed.error).toContain('Synthetic solver failure');
        expect(asyncSession.getPlacementAnchor()).toBeDefined();
        expect(asyncSession.isInProgress()).toBe(true);
        expect(asyncSession.getPrimitiveIds()).toEqual(anchorIds);
        expect(asyncSession.getDimensions()).toHaveLength(0);
        expect(asyncSession.getStatus().hintKind).toBe('warning');
        const asyncRetried = await asyncSession.commitPlacement(asyncResolution.request);
        expect(asyncRetried.success).toBe(true);
        expect(asyncSession.getDimensions()).toHaveLength(1);
        asyncSession.destroy();
    });
});

describe('SketchModeController typed placement', () => {
    let controller: SketchModeController;
    let scene: THREE.Scene;
    let container: HTMLElement;

    beforeEach(async () => {
        vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '' }));
        container = {
            clientWidth: 600,
            clientHeight: 400,
            getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 400 })
        } as HTMLElement;
        scene = new THREE.Scene();
        controller = new SketchModeController(
            container,
            scene,
            { domElement: container } as THREE.WebGLRenderer,
            { target: new THREE.Vector3(), enabled: true, update: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() },
            vi.fn()
        );
        await controller.enterSketch('XY');
        controller.getSession()!.setSnapEnabled(false);
    });

    afterEach(() => {
        controller.dispose();
        vi.unstubAllGlobals();
    });

    function clientForSketch(x: number, y: number): { x: number; y: number } {
        const world = sketchToWorld({ x, y }, controller.getDatumPlane());
        const ndc = new THREE.Vector3(world.x, world.y, world.z).project(controller.getActiveCamera());
        return {
            x: ((ndc.x + 1) / 2) * 600,
            y: ((-ndc.y + 1) / 2) * 400
        };
    }

    function moveTo(x: number, y: number): void {
        const client = clientForSketch(x, y);
        controller.onPointerMove(client.x, client.y);
    }

    async function clickAt(x: number, y: number): Promise<void> {
        const client = clientForSketch(x, y);
        controller.onPointerMove(client.x, client.y);
        controller.onPointerDown(client.x, client.y, false, false, 0);
        await controller.onPointerUp(client.x, client.y);
    }

    async function enterAndApply(fields: Partial<Record<PlacementFieldKey, string>>, initialText?: string): Promise<boolean> {
        const start = controller.startPlacementEntry(initialText);
        expect(start.started).toBe(true);
        for (const [key, text] of Object.entries(fields)) {
            if (text !== undefined) {
                controller.updatePlacementField(key as PlacementFieldKey, text);
            }
        }
        const result = await controller.applyPlacementDimensions();
        return result.ok;
    }

    it('types a 30 x 10 rectangle, keeps one undo entry, suppresses duplicate auto-dimension, and round-trips through undo/redo', async () => {
        controller.setAutoDimensionEnabled(true);
        const events: string[] = [];
        controller.onStableSketch((event) => events.push(event.reason));
        controller.setTool('rectangle');
        await clickAt(2, 4);
        let state = controller.getPlacementState()!;
        expect(state.available).toBe(true);
        expect(state.active).toBe(false);
        expect(state.fields.map((field) => field.key)).toEqual(['width', 'height']);
        moveTo(32, 14);
        state = controller.getPlacementState()!;
        expect(state.fields.find((field) => field.key === 'width')?.effectiveValue).toBeCloseTo(30, 5);
        expect(state.fields.find((field) => field.key === 'height')?.effectiveValue).toBeCloseTo(10, 5);
        expect(state.fields.find((field) => field.key === 'width')?.displayValue).toBe('30');
        expect(state.hint).toBeUndefined();
        expect(controller.getStableSketchSnapshot()).toBeUndefined();

        const start = controller.startPlacementEntry('3');
        expect(start.started).toBe(true);
        expect(start.focusField).toBe('width');
        state = controller.getPlacementState()!;
        expect(state.active).toBe(true);
        expect(state.fields.find((field) => field.key === 'width')).toMatchObject({ text: '3', locked: true });
        // Pointer movement is frozen while editing.
        moveTo(50, 50);
        controller.updatePlacementField('width', '30');
        controller.updatePlacementField('height', '10');
        const apply = await controller.applyPlacementDimensions();
        expect(apply.ok).toBe(true);
        expect(controller.getPlacementState()).toBeUndefined();
        expect(controller.getAutoDimensionInput()).toBeUndefined();

        const session = controller.getSession()!;
        expect(session.getPrimitives().filter((primitive) => primitive.type === 'line')).toHaveLength(4);
        expect(session.getDimensions()).toHaveLength(2);
        const bounds = solvedBounds(session)!;
        expect(bounds.minX).toBeCloseTo(2, 6);
        expect(bounds.maxX).toBeCloseTo(32, 6);
        expect(bounds.minY).toBeCloseTo(4, 6);
        expect(bounds.maxY).toBeCloseTo(14, 6);
        expect(controller.nextUndoDescription).toBe('Place rectangle with dimensions');
        expect(controller.canUndo()).toBe(true);
        expect(events).toContain('gesture');

        await controller.undo();
        expect(controller.getSession()!.getPrimitives()).toHaveLength(0);
        expect(controller.getSession()!.getDimensions()).toHaveLength(0);
        expect(controller.canRedo()).toBe(true);
        expect(controller.getStableSketchSnapshot()?.primitives.length).toBe(0);
        await controller.redo();
        expect(controller.getSession()!.getDimensions()).toHaveLength(2);
        const redoneBounds = solvedBounds(controller.getSession()!)!;
        expect(redoneBounds.maxX - redoneBounds.minX).toBeCloseTo(30, 6);
        expect(controller.nextUndoDescription).toBe('Place rectangle with dimensions');
        expect(controller.canRedo()).toBe(false);
        expect(events).toEqual(expect.arrayContaining(['gesture', 'undo', 'redo']));
        expect(controller.getStableSketchSequence()).toBeGreaterThanOrEqual(3);
        expect(controller.getStableSketchEvent()?.reason).toBe('redo');

        // A plain freehand line still gets the post-placement auto prompt.
        controller.setTool('line');
        await clickAt(1, 30);
        await clickAt(6, 30);
        expect(controller.getAutoDimensionInput()?.kind).toBe('line');
    });

    it('supports center and rounded modes, construction flags, parameter bindings, and a single locked field', async () => {
        controller.setTool('rectangle');
        controller.cycleToolMode();
        await clickAt(2, 4);
        moveTo(20, 20);
        const start = controller.startPlacementEntry();
        expect(start.started).toBe(true);
        controller.updatePlacementField('width', '30');
        controller.updatePlacementField('height', '10');
        const centerApply = await controller.applyPlacementDimensions();
        expect(centerApply.ok).toBe(true);
        let session = controller.getSession()!;
        let bounds = solvedBounds(session)!;
        expect(bounds.minX).toBeCloseTo(-13, 6);
        expect(bounds.maxX).toBeCloseTo(17, 6);
        expect(bounds.minY).toBeCloseTo(-1, 6);
        expect(bounds.maxY).toBeCloseTo(9, 6);
        expect(session.getDimensions()).toHaveLength(2);

        controller.setTool('rectangle');
        controller.setConstruction(true);
        controller.cycleToolMode();
        // The previous gesture left the shared tool mode at center; M moves to rounded.
        session = controller.getSession()!;
        expect(session.getRectangleMode()).toBe('rounded');
        await clickAt(2, 20);
        moveTo(32, 30);
        expect(await enterAndApply({ width: '30', height: '10' })).toBe(true);
        const arcs = session.getPrimitives().filter((primitive) => primitive.type === 'arc');
        expect(arcs).toHaveLength(4);
        const newLines = session.getPrimitives().filter((primitive) => primitive.type === 'line' && primitive.construction);
        expect(newLines).toHaveLength(4);
        const roundedBounds = solvedBounds(session, (primitive) => primitive.construction)!;
        expect(roundedBounds.minX).toBeCloseTo(2, 5);
        expect(roundedBounds.maxX).toBeCloseTo(32, 5);
        expect(roundedBounds.minY).toBeCloseTo(20, 5);
        expect(roundedBounds.maxY).toBeCloseTo(30, 5);
        controller.setConstruction(false);

        // Named parameter binding and a single locked width dimension.
        await session.addParameter('span', 30);
        controller.setTool('rectangle');
        controller.cycleToolMode();
        expect(session.getRectangleMode()).toBe('corner');
        await clickAt(0, 50);
        moveTo(30, 57);
        expect(await enterAndApply({ width: 'span' })).toBe(true);
        const widthDimension = session
            .getDimensions()
            .filter((dimension) => dimension.kind === 'distanceH')
            .at(-1)!;
        expect(widthDimension.parameter).toBe('span');
        expect(widthDimension.value).toBeCloseTo(30, 6);
        expect(session.getDimensions().filter((dimension) => dimension.kind === 'distanceH')).toHaveLength(3);
        expect(session.getDimensions().filter((dimension) => dimension.kind === 'distanceV')).toHaveLength(2);
        expect(session.getDimensions().filter((dimension) => dimension.kind === 'radius')).toHaveLength(4);
    });

    it('validates invalid fields with focus, backs out entry with Escape, and protects redo when placement aborts', async () => {
        // Establish redo history with one point.
        controller.setTool('point');
        await clickAt(1, 1);
        await controller.undo();
        expect(controller.canRedo()).toBe(true);

        controller.setTool('rectangle');
        await clickAt(2, 4);
        moveTo(20, 14);
        const start = controller.startPlacementEntry('0');
        expect(start.started).toBe(true);
        controller.updatePlacementField('height', '10');
        const invalid = await controller.applyPlacementDimensions();
        expect(invalid.ok).toBe(false);
        expect(invalid.focusField).toBe('width');
        expect(invalid.errors?.width).toContain('greater than 0');
        let state = controller.getPlacementState()!;
        expect(state.active).toBe(true);
        expect(state.error).toContain('greater than 0');
        expect(state.focusField).toBe('width');
        expect(state.fields.find((field) => field.key === 'width')?.error).toBeDefined();
        expect(controller.getSession()!.getPrimitives()).toHaveLength(1); // only staged anchor
        expect(controller.getSession()!.getDimensions()).toHaveLength(0);

        controller.updatePlacementField('width', '1e');
        const partial = await controller.applyPlacementDimensions();
        expect(partial.ok).toBe(false);
        expect(partial.errors?.width).toContain('Invalid value');
        expect(controller.getSession()!.getPrimitives()).toHaveLength(1);

        controller.updatePlacementField('width', 'missing');
        const unknown = await controller.applyPlacementDimensions();
        expect(unknown.ok).toBe(false);
        expect(unknown.errors?.width).toContain("Unknown parameter 'missing'");

        // First Escape backs out of entry, second cancels placement and restores redo.
        controller.onEscape();
        state = controller.getPlacementState()!;
        expect(state.active).toBe(false);
        expect(controller.getSession()!.isInProgress()).toBe(true);
        expect(state.fields.every((field) => field.text === '')).toBe(true);
        expect(state.error).toBeUndefined();
        controller.onEscape();
        expect(controller.getPlacementState()).toBeUndefined();
        expect(controller.getSession()!.getPrimitives()).toHaveLength(0);
        expect(controller.getSession()!.isInProgress()).toBe(false);
        expect(controller.canRedo()).toBe(true);
        await controller.redo();
        expect(controller.getSession()!.getPrimitives()).toHaveLength(1);
    });

    it('keeps the draft editable across async failures and commits cleanly after a retry', async () => {
        controller.setTool('rectangle');
        await clickAt(2, 4);
        moveTo(32, 14);
        controller.startPlacementEntry('3');
        controller.updatePlacementField('width', '30');
        controller.updatePlacementField('height', '10');
        const session = controller.getSession()!;
        const originalCommit = session.commitPlacement.bind(session);
        let attempts = 0;
        session.commitPlacement = vi.fn(async (request) => {
            attempts += 1;
            if (attempts === 1) {
                throw new Error('Synthetic async failure');
            }
            return originalCommit(request);
        });
        const failed = await controller.applyPlacementDimensions();
        expect(failed.ok).toBe(false);
        expect(failed.error).toContain('Synthetic async failure');
        const state = controller.getPlacementState()!;
        expect(state.active).toBe(true);
        expect(state.error).toContain('Synthetic async failure');
        expect(state.fields.find((field) => field.key === 'width')?.text).toBe('30');
        expect(state.fields.find((field) => field.key === 'height')?.text).toBe('10');
        expect(session.getPrimitives()).toHaveLength(1);
        expect(session.getDimensions()).toHaveLength(0);
        expect(controller.getStableSketchSnapshot()).toBeUndefined();
        const succeeded = await controller.applyPlacementDimensions();
        expect(succeeded.ok).toBe(true);
        expect(attempts).toBe(2);
        expect(controller.getSession()!.getDimensions()).toHaveLength(2);
        expect(
            controller
                .getSession()!
                .getPrimitives()
                .filter((primitive) => primitive.type === 'line')
        ).toHaveLength(4);
    });

    it('clears pending placement on undo and ignores late async apply results after exit', async () => {
        controller.setTool('rectangle');
        await clickAt(0, 0);
        moveTo(10, 10);
        controller.startPlacementEntry('5');
        await controller.undo();
        expect(controller.getPlacementState()).toBeUndefined();
        expect(controller.getSession()!.isInProgress()).toBe(false);
        expect(controller.getSession()!.getPrimitives()).toHaveLength(0);

        controller.setTool('line');
        await clickAt(1, 1);
        moveTo(1, 11);
        controller.startPlacementEntry('1');
        const session = controller.getSession()!;
        let resolveCommit!: (value: { success: boolean }) => void;
        session.commitPlacement = vi.fn(
            () =>
                new Promise<{ success: boolean }>((resolve) => {
                    resolveCommit = resolve;
                })
        );
        const pending = controller.applyPlacementDimensions();
        await controller.exitSketch();
        resolveCommit({ success: true });
        const late = await pending;
        expect(late.ok).toBe(false);
        expect(late.error).toContain('cancelled');
        expect(controller.isActive).toBe(false);
        expect(controller.getPlacementState()).toBeUndefined();
    });

    it('moves only the erased entry state on tool change and clears pending state on exit and dispose', async () => {
        controller.setTool('line');
        await clickAt(0, 0);
        moveTo(10, 0);
        controller.startPlacementEntry('5');
        controller.setTool('circle');
        expect(controller.getPlacementState()).toBeUndefined();
        expect(controller.getSession()!.getPrimitives()).toHaveLength(0);

        controller.setTool('circle');
        await clickAt(1, 1);
        moveTo(5, 1);
        controller.startPlacementEntry('4');
        await controller.exitSketch();
        expect(controller.getPlacementState()).toBeUndefined();
        expect(controller.getStableSketchSnapshot()).toBeUndefined();
    });
});
