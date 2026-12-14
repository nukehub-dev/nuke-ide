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
// HYPOTHETICAL OR OTHERWISE) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY,
// WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR
// OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF
// ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { describe, expect, it } from 'vitest';
import { resolveVisibleTooltipPlacement } from './tooltip';

const VW = 1600;
const VH = 900;
const MARGIN = 8;

function rect(left: number, top: number, width: number, height: number) {
    return { left, top, width, height, right: left + width, bottom: top + height };
}

/** Box edges under the component's per-side CSS transforms. */
function boxOf(result: ReturnType<typeof resolveVisibleTooltipPlacement>, tipWidth: number, tipHeight: number) {
    switch (result.position) {
        case 'bottom':
            return { left: result.x - tipWidth / 2, top: result.y, right: result.x + tipWidth / 2, bottom: result.y + tipHeight };
        case 'left':
            return { left: result.x - tipWidth, top: result.y - tipHeight / 2, right: result.x, bottom: result.y + tipHeight / 2 };
        case 'right':
            return { left: result.x, top: result.y - tipHeight / 2, right: result.x + tipWidth, bottom: result.y + tipHeight / 2 };
        default:
            return { left: result.x - tipWidth / 2, top: result.y - tipHeight, right: result.x + tipWidth / 2, bottom: result.y };
    }
}

function expectInside(
    result: ReturnType<typeof resolveVisibleTooltipPlacement>,
    tipWidth: number,
    tipHeight: number,
    vw = VW,
    vh = VH
): void {
    const box = boxOf(result, tipWidth, tipHeight);
    expect(box.left).toBeGreaterThanOrEqual(MARGIN - 1e-9);
    expect(box.top).toBeGreaterThanOrEqual(MARGIN - 1e-9);
    expect(box.right).toBeLessThanOrEqual(vw - MARGIN + 1e-9);
    expect(box.bottom).toBeLessThanOrEqual(vh - MARGIN + 1e-9);
}

describe('resolveVisibleTooltipPlacement', () => {
    it('keeps the requested side when the measured box fits', () => {
        const result = resolveVisibleTooltipPlacement(rect(100, 100, 50, 20), 'right', 200, 30, VW, VH);
        expect(result).toEqual({ x: 158, y: 110, position: 'right' });
        expectInside(result, 200, 30);
    });

    it('flips right to left near the right edge (long tooltip in a sidebar)', () => {
        const result = resolveVisibleTooltipPlacement(rect(1400, 100, 60, 20), 'right', 300, 30, VW, VH);
        expect(result.position).toBe('left');
        expect(result.x).toBe(1392);
        expectInside(result, 300, 30);
    });

    it('flips left to right near the left edge', () => {
        const result = resolveVisibleTooltipPlacement(rect(20, 100, 40, 20), 'left', 200, 30, VW, VH);
        expect(result.position).toBe('right');
        expectInside(result, 200, 30);
    });

    it('shifts a centered top tooltip right at the left edge instead of clipping', () => {
        const result = resolveVisibleTooltipPlacement(rect(10, 400, 30, 20), 'top', 200, 30, VW, VH);
        expect(result.position).toBe('top');
        expect(result.x).toBe(108);
        expectInside(result, 200, 30);
    });

    it('flips bottom to top near the bottom edge', () => {
        const result = resolveVisibleTooltipPlacement(rect(700, 860, 60, 30), 'bottom', 200, 30, VW, VH);
        expect(result.position).toBe('top');
        expectInside(result, 200, 30);
    });

    it('clamps inside the viewport when both sides overflow', () => {
        const result = resolveVisibleTooltipPlacement(rect(150, 100, 100, 20), 'right', 380, 30, 400, VH);
        expectInside(result, 380, 30, 400, VH);
    });

    it('clamps a near-full-width bottom tooltip on both horizontal edges', () => {
        const result = resolveVisibleTooltipPlacement(rect(300, 100, 80, 20), 'bottom', 380, 30, 400, VH);
        expectInside(result, 380, 30, 400, VH);
    });
});
