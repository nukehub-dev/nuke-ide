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
 * Pure helpers for the XDMF field-probe dialog: line sampling, the point
 * budget shared with `base.xdmf-probe`, and CSV/filename serialization.
 *
 * No React, DOM, or Theia imports; the dialog and its vitest cover this file.
 */

import type { FieldProbePoint, FieldProbeResult } from '../../common/base-visualizer-protocol';

/** Default number of samples along a probe line (matches the dialog form). */
export const FIELD_PROBE_DEFAULT_SAMPLES = 20;

/** Minimum line sample count; a line needs two endpoints. */
export const FIELD_PROBE_MIN_SAMPLES = 2;

/** Maximum line sample count (the backend caps probe points at 256). */
export const FIELD_PROBE_MAX_SAMPLES = 256;

/** Above this many exported times the table switches to a step selector. */
export const FIELD_PROBE_STEP_COLUMNS = 8;

/**
 * Clamp a line sample count into 2..256; non-finite input falls back to the
 * 20-sample default.
 */
export function clampFieldProbeSamples(value: number): number {
    if (!Number.isFinite(value)) {
        return FIELD_PROBE_DEFAULT_SAMPLES;
    }
    return Math.min(FIELD_PROBE_MAX_SAMPLES, Math.max(FIELD_PROBE_MIN_SAMPLES, Math.floor(value)));
}

/**
 * Inclusive samples from `start` to `end` (both endpoints present). The
 * backend samples the nearest node per point, so this is the line's point
 * grid, not an interpolation. Non-finite endpoints yield an empty list.
 */
export function pointsAlongLine(
    start: readonly [number, number, number],
    end: readonly [number, number, number],
    samples: number
): FieldProbePoint[] {
    if (![...start, ...end].every((value) => Number.isFinite(value))) {
        return [];
    }
    const count = clampFieldProbeSamples(samples);
    if (count < 2) {
        return [[start[0], start[1], start[2]]];
    }
    const points: FieldProbePoint[] = [];
    for (let index = 0; index < count; index++) {
        const fraction = index / (count - 1);
        points.push([
            start[0] + (end[0] - start[0]) * fraction,
            start[1] + (end[1] - start[1]) * fraction,
            start[2] + (end[2] - start[2]) * fraction
        ]);
    }
    return points;
}

/** RFC 4180 field: quote only when a delimiter/quote/newline is present. */
function csvField(value: string): string {
    return /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** CSV cell for a finite number; missing/non-finite values stay blank. */
function csvValue(value: number | null | undefined): string {
    return value !== null && value !== undefined && Number.isFinite(value) ? String(value) : '';
}

/**
 * Serialize a probe payload to CSV (`point,x,y,z,time,array,value`) plus a
 * trailing newline. Every probed array is exported; point indices are 1-based
 * to match the results table, and missing samples stay blank.
 */
export function fieldProbeCsv(result: FieldProbeResult): string {
    const lines = ['point,x,y,z,time,array,value'];
    result.points.forEach((point, pointIndex) => {
        for (const step of result.steps) {
            for (const array of result.arrays) {
                const value = step.values[array]?.[pointIndex];
                lines.push(
                    [
                        String(pointIndex + 1),
                        csvValue(point[0]),
                        csvValue(point[1]),
                        csvValue(point[2]),
                        csvValue(step.time),
                        csvField(array),
                        csvValue(value)
                    ].join(',')
                );
            }
        }
    });
    return `${lines.join('\n')}\n`;
}

/** Download name for a probe export: `probe_<stem>.csv`. */
export function fieldProbeExportFileName(fileName: string): string {
    const stem = fileName.replace(/\.[^.]+$/, '') || 'field';
    return `probe_${stem}.csv`;
}
