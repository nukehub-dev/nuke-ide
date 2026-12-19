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

import type { SketchSession } from '../../sketch/sketch-session';

/** Read the next action from the live session so rejected clicks and cancellation never advance a separate counter. */
export function sketchToolHint(session: SketchSession, selectionCount: number): string {
    const tool = session.getTool();
    const stage = session.getPlacementStage();
    const step = (...prompts: string[]): string => prompts[stage] ?? prompts[0];
    switch (tool) {
        case 'select':
            return 'Click to select · Ctrl+click to select more · Q for shortcuts · Del to delete · Esc to clear';
        case 'point':
            return 'Click to place a point';
        case 'line':
            return step('Click the start point', 'Click the end point');
        case 'circle':
            return step('Click the center', 'Click to set the radius');
        case 'arc3':
            return step('Click the start point', 'Click a point on the arc', 'Click the end point');
        case 'rectangle': {
            const mode = session.getRectangleMode();
            const pick =
                mode === 'center'
                    ? step('Click the center', 'Click a corner')
                    : step('Click the first corner', 'Click the opposite corner');
            return `${pick} · M for ${mode === 'corner' ? 'center' : mode === 'center' ? 'rounded' : 'corner'} mode`;
        }
        case 'slot':
            return step('Click the first center', 'Click the second center', 'Click to set the slot width');
        case 'ellipse':
            return step('Click the center', 'Click the major-axis endpoint', 'Click to set the minor radius');
        case 'bspline':
            return stage < 2
                ? step('Click the first pole', 'Click the second pole')
                : 'Click to add a pole · Enter or double-click to finish';
        case 'trim':
            return 'Click the segment to remove between intersections';
        case 'extend':
            return 'Click near the end to extend to the next curve';
        case 'split':
            return 'Click where the curve should split';
        case 'sketchFillet':
        case 'sketchChamfer':
            return step(
                'Click the first line',
                'Click a line sharing the corner',
                tool === 'sketchFillet' ? 'Click to set the radius' : 'Click to set the distance'
            );
        case 'polyline': {
            const arc = session.getPolylineMode() === 'arc';
            const pick = step('Click the start point', arc ? 'Click a point on the arc' : 'Click the next point', 'Click the arc endpoint');
            return `${pick} · M for ${arc ? 'lines' : 'arcs'}${stage ? ' · Enter to finish' : ''}`;
        }
        case 'polygon':
            return `${step('Click the center', 'Click a vertex')} · ${session.getPolygonSides()} sides · M to change`;
        case 'arcSlot':
            return step('Click the center', 'Click the arc start', 'Click the arc end', 'Click to set the slot width');
        case 'move':
        case 'copy':
        case 'rotate':
        case 'mirrorTool':
            if (!selectionCount) {
                return 'Press S and select geometry first';
            }
            if (tool === 'mirrorTool') {
                return 'Click the line to use as the mirror axis';
            }
            return tool === 'rotate'
                ? step('Click the center of rotation', 'Click to set the angle')
                : step('Click a base point', 'Click the destination');
    }
}
