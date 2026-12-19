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

import { describe, expect, it } from 'vitest';
import { PlanegcsSketchSolver } from '../../../common/sketch-solver';
import { SketchSession, SKETCH_TOOL_SHORTCUTS, type SketchTool } from '../../sketch/sketch-session';
import { sketchToolHint } from './sketch-tool-hint';

async function start(tool: SketchTool): Promise<SketchSession> {
    const session = await SketchSession.create(await PlanegcsSketchSolver.create(), {
        id: 'guide',
        name: 'Guide',
        datumId: 'xy'
    });
    session.setTool(tool);
    return session;
}

describe('sketch tool instructions', () => {
    it('guides every tool and explains the selection requirement', async () => {
        const session = await start('select');
        for (const tool of Object.values(SKETCH_TOOL_SHORTCUTS)) {
            session.setTool(tool);
            expect(sketchToolHint(session, 1)).toBeTruthy();
        }
        session.setTool('move');
        expect(sketchToolHint(session, 0)).toContain('select geometry');
        expect(sketchToolHint(session, 1)).toContain('base point');
    });

    it('follows accepted clicks only and resets on completion and cancellation', async () => {
        const session = await start('line');
        const hint = () => sketchToolHint(session, 0);
        expect(hint()).toContain('start point');
        await session.click({ x: 0, y: 0 });
        await session.click({ x: 0, y: 0 });
        expect(hint()).toContain('end point');
        await session.click({ x: 10, y: 0 });
        expect(hint()).toContain('start point');
        session.setTool('arc3');
        await session.click({ x: 0, y: 0 });
        expect(hint()).toContain('point on the arc');
        await session.click({ x: 3, y: 2 });
        expect(hint()).toContain('end point');
        session.cancel();
        expect(hint()).toContain('start point');
    });

    it('tracks polyline arc midpoint cancellation, mode changes and spline pole counts', async () => {
        const session = await start('polyline');
        const hint = () => sketchToolHint(session, 0);
        session.cycleMode();
        await session.click({ x: 0, y: 0 });
        expect(hint()).toContain('point on the arc');
        await session.click({ x: 5, y: 8 });
        expect(hint()).toContain('arc endpoint');
        session.cancel();
        expect(hint()).toContain('point on the arc');
        session.cycleMode();
        expect(hint()).toContain('next point');
        session.setTool('bspline');
        expect(session.getStatus().hint).toBeUndefined();
        await session.click({ x: 2, y: 2 });
        expect(hint()).toContain('second pole');
        await session.click({ x: 7, y: 4 });
        expect(hint()).toContain('finish');
    });
});
