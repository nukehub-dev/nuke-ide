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
import { SketchModeController } from './sketch-mode-controller';
import type { SketchSession } from './sketch-session';

// Use a file path for Node in place of the browser bundle's data URL.
vi.mock('./planegcs-wasm-url', () => ({
    getPlanegcsWasmUrl: () => require.resolve('@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm')
}));

describe('SketchModeController inspection', () => {
    let controller: SketchModeController;
    let scene: THREE.Scene;
    let session: SketchSession;
    let points: string[];

    beforeEach(async () => {
        vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '' }));
        const container = {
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
        session = controller.getSession()!;
        session.setTool('point');
        session.setSnapEnabled(false);
        await session.click({ x: 0, y: 0 });
        await session.click({ x: 10, y: 0 });
        await session.click({ x: 2, y: 8 });
        points = session.getPrimitiveIds();
        controller.setTool('select');
    });

    afterEach(() => {
        controller.dispose();
        vi.unstubAllGlobals();
    });

    it('highlights one conflicting dimension or the entire group while preserving the editing selection and history', async () => {
        const pair = points.slice(0, 2);
        const first = await session.addConstraint('distance', pair, 5);
        const second = await session.addConstraint('distance', pair, 6);
        expect(controller.getStatus().conflicting).toEqual(expect.arrayContaining([first.constraintId, second.constraintId]));
        controller.selectPrimitiveForContextMenu(points[2]);
        const before = session.toSketchDef();
        const labels = () =>
            controller
                .getDimensionLabels()
                .filter((label) => label.highlighted)
                .map((label) => label.id);
        const markers = scene.getObjectByName('sketch-selection')!;
        controller.highlightDiagnostics('conflicting', first.constraintId);
        expect(controller.getDiagnosticHighlight()).toEqual({ kind: 'conflicting', id: first.constraintId });
        expect(markers.children).toHaveLength(3);
        expect(labels()).toEqual([first.dimensionId]);
        controller.highlightDiagnostics('conflicting', second.constraintId);
        expect(labels()).toEqual([second.dimensionId]);
        controller.highlightDiagnostics('conflicting');
        expect(labels()).toEqual([first.dimensionId, second.dimensionId]);
        controller.clearDiagnosticHighlight();
        expect(labels()).toEqual([]);
        expect(markers.children).toHaveLength(1);
        expect([...controller.getSelection()]).toEqual([points[2]]);
        expect(session.getSelection()).toEqual([points[2]]);
        expect(session.toSketchDef()).toEqual(before);
        expect(controller.canUndo()).toBe(false);
    });

    it('ignores wrong groups and stale ids, and removes the highlight after a solve or exit', async () => {
        const pair = points.slice(0, 2);
        await session.addConstraint('distance', pair, 10);
        await session.addConstraint('distance', pair, 10);
        const [id] = controller.getStatus().redundant;
        expect(id).toBeDefined();
        controller.highlightDiagnostics('conflicting', id);
        expect(controller.getDiagnosticHighlight()).toBeUndefined();
        controller.highlightDiagnostics('redundant', id);
        expect(controller.getDiagnosticHighlight()?.id).toBe(id);
        controller.highlightDiagnostics('redundant', 'missing');
        expect(controller.getDiagnosticHighlight()).toBeUndefined();
        controller.highlightDiagnostics('redundant', id);
        await session.addConstraint('fix', [points[2]]);
        expect(controller.getDiagnosticHighlight()).toBeUndefined();
        controller.highlightDiagnostics('redundant');
        expect(controller.getDiagnosticHighlight()?.kind).toBe('redundant');
        await controller.exitSketch();
        expect(controller.getDiagnosticHighlight()).toBeUndefined();
    });

    it('marks the endpoints of a redundant line without selecting them and removes the marks on Escape', async () => {
        controller.setTool('line');
        await session.click({ x: 1, y: 20 });
        await session.click({ x: 12, y: 22 });
        controller.setTool('select');
        const line = session.getPrimitives().find((primitive) => primitive.type === 'line')!;
        await session.addConstraint('horizontal', [line.id]);
        await session.addConstraint('horizontal', [line.id]);
        expect(controller.getStatus().redundant.length).toBeGreaterThan(0);
        controller.highlightDiagnostics('redundant');
        const markers = scene.getObjectByName('sketch-selection')!;
        expect(markers.children.filter((child) => child instanceof THREE.Points)).toHaveLength(2);
        expect(markers.children.filter((child) => child instanceof THREE.Line)).toHaveLength(1);
        expect(session.getSelection()).toEqual([]);
        controller.onEscape();
        expect(markers.children).toHaveLength(0);
        expect(controller.getDiagnosticHighlight()).toBeUndefined();
    });

    it('pairs a checkpoint label with its snapshot through undo and redo', async () => {
        session.setTool('point');
        controller.checkpoint('Add point');
        await session.click({ x: 20, y: 20 });
        expect(controller.nextUndoDescription).toBe('Add point');
        expect(controller.nextRedoDescription).toBeUndefined();
        await controller.undo();
        expect(controller.nextUndoDescription).toBeUndefined();
        expect(controller.nextRedoDescription).toBe('Add point');
        await controller.redo();
        expect(controller.nextUndoDescription).toBe('Add point');
        expect(controller.nextRedoDescription).toBeUndefined();
    });

    it('does not relabel a successful gesture on a duplicate checkpoint', async () => {
        session.setTool('point');
        controller.checkpoint('Add point');
        controller.checkpoint('Cancelled gesture');
        expect(controller.nextUndoDescription).toBe('Add point');
        await session.click({ x: 20, y: 20 });
        // A checkpoint of the unchanged post-gesture state followed by a
        // differently labelled duplicate keeps the second gesture's label.
        controller.checkpoint('Move point');
        controller.checkpoint('Cancelled gesture');
        expect(controller.nextUndoDescription).toBe('Move point');
    });

    it('falls back to a generic label for unlabeled checkpoints', async () => {
        session.setTool('point');
        controller.checkpoint();
        await session.click({ x: 20, y: 20 });
        expect(controller.nextUndoDescription).toBe('Edit sketch');
    });

    it('cancels a pending value first, then clears both selection sets with one Escape', async () => {
        controller.selectPrimitiveForContextMenu(points[0]);
        await controller.applyConstraintToTargets('distance', points.slice(0, 2));
        controller.onEscape();
        expect(session.getSelection()).toEqual([points[0]]);
        controller.onEscape();
        expect([...controller.getSelection()]).toEqual([]);
        expect(session.getSelection()).toEqual([]);
    });
});
