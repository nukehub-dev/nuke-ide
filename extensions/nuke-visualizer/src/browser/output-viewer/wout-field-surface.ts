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
 * Pure interior magnetic-surface geometry and color helpers for the VMEC
 * equilibrium viewer. No three.js, React or DOM imports here so seam
 * connectivity, period replication, fixed color ranges and constant-data
 * handling are unit-testable in Node.
 *
 * The selected interior surface uses the exact R-Z samples of the loaded
 * geometry level repeated by field period, and the matching supplied scalar
 * magnitude repeated by period. No scalar is interpolated along theta or
 * angle and no outer boundary VTP geometry is painted with interior samples.
 */

import { getColormap, sampleColormap } from '../viewer-core/colormaps';
import type { WoutField } from '../../common/wout-field-protocol';
import { validateWoutFieldForSnapshot } from '../../common/wout-field-protocol';
import { woutRzOffset } from '../../common/wout-protocol';
import type { WoutSnapshot } from '../../common/wout-protocol';

export const WOUT_FIELD_COLORMAP_NAME = 'Viridis' as const;

export interface WoutFieldRange {
    readonly minT: number;
    readonly maxT: number;
    readonly constant: boolean;
}

export interface WoutFieldSurface {
    /** Interior full-grid radius row index matching the geometry level. */
    readonly levelIndex: number;
    /** Zero-based position within `field.rows`. */
    readonly fieldRowIndex: number;
    readonly digest: string;
    readonly nfp: number;
    readonly anglesPerPeriod: number;
    readonly thetaCount: number;
    readonly periodCount: number;
    /** Flat XYZ positions in metres, `[period][angle][theta]` order. */
    readonly positions: Float32Array;
    /** One supplied tesla magnitude per vertex repeated by period. */
    readonly scalars: Float32Array;
    /** Wrapped triangle indices closing both toroidal and poloidal seams. */
    readonly indices: Uint32Array;
    readonly pointCount: number;
    readonly triangleCount: number;
}

/** Compute one fixed global magnitude range across every interior row of a field. */
export function computeWoutFieldRange(field: WoutField): WoutFieldRange {
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    for (const anglePlane of field.magnitudes) {
        for (const thetaPlane of anglePlane) {
            for (const value of thetaPlane) {
                if (!Number.isFinite(value)) {
                    continue;
                }
                if (value < min) min = value;
                if (value > max) max = value;
            }
        }
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
        return { minT: 0, maxT: 0, constant: true };
    }
    return { minT: min, maxT: max, constant: max === min };
}

/** Normalize one magnitude into [0, 1] for a fixed range; constant data maps to the palette midpoint. */
export function normalizeWoutFieldMagnitude(value: number, range: WoutFieldRange): number {
    if (!Number.isFinite(value)) {
        return 0;
    }
    if (range.constant) {
        return 0.5;
    }
    const span = range.maxT - range.minT;
    if (!(span > 0) || !Number.isFinite(span)) {
        return 0.5;
    }
    return Math.min(1, Math.max(0, (value - range.minT) / span));
}

/** Sample the fixed perceptually uniform Viridis palette for a tesla magnitude. */
export function sampleWoutFieldColor(value: number, range: WoutFieldRange): [number, number, number] {
    const definition = getColormap(WOUT_FIELD_COLORMAP_NAME);
    if (!definition) {
        return [0.5, 0.5, 0.5];
    }
    return sampleColormap(definition, normalizeWoutFieldMagnitude(value, range));
}

/** CSS linear gradient for the fixed field legend. */
export function woutFieldLegendGradient(samples = 12): string {
    const definition = getColormap(WOUT_FIELD_COLORMAP_NAME);
    const stops: string[] = [];
    for (let index = 0; index < samples; index++) {
        const color = definition
            ? sampleColormap(definition, samples === 1 ? 0 : index / (samples - 1))
            : ([0.5, 0.5, 0.5] as [number, number, number]);
        stops.push(`rgb(${color.map((channel) => Math.round(channel * 255)).join(', ')})`);
    }
    return `linear-gradient(to right, ${stops.join(', ')})`;
}

/** Interior field rows that match the loaded geometry levels, in geometry order. */
export function woutFieldInteriorLevels(snapshot: WoutSnapshot, field: WoutField): readonly number[] {
    const interior = snapshot.levels
        .map((level) => level.index)
        .filter((index) => index > 0 && index < snapshot.ns - 1)
        .sort((left, right) => left - right);
    if (field.rows.length !== interior.length || field.rows.some((row, index) => row !== interior[index])) {
        return [];
    }
    return interior;
}

/**
 * Build one matching interior magnetic surface for the selected geometry level.
 * Throws an actionable error for malformed/mismatched data or unsupported
 * (axis/boundary) surfaces; callers keep the boundary geometry usable.
 */
export function buildWoutFieldSurface(snapshot: WoutSnapshot, field: WoutField, levelIndex: number): WoutFieldSurface {
    const mismatch = validateWoutFieldForSnapshot(field, snapshot);
    if (mismatch) {
        throw new Error(mismatch);
    }
    const levelArrayIndex = snapshot.levels.findIndex((level) => level.index === levelIndex);
    if (levelArrayIndex < 0) {
        throw new Error(`Surface row ${levelIndex} is not one of the loaded equilibrium levels.`);
    }
    if (!(levelIndex > 0 && levelIndex < snapshot.ns - 1)) {
        throw new Error('Field magnitudes are available only on validated interior surfaces, not the axis or outer boundary.');
    }
    const fieldRowIndex = field.rows.indexOf(levelIndex);
    if (fieldRowIndex < 0) {
        throw new Error('The selected surface is not present in the loaded field response.');
    }
    const angles = snapshot.anglesPerPeriod;
    const theta = snapshot.thetaCount;
    const nfp = snapshot.nfp;
    const levelCount = snapshot.levels.length;
    if (angles <= 0 || theta <= 0 || nfp <= 0 || levelCount <= 0) {
        throw new Error('The loaded equilibrium has invalid sampling dimensions.');
    }
    if (snapshot.rz.length < angles * theta * levelCount * 2) {
        throw new Error('The loaded equilibrium geometry buffer is incomplete.');
    }
    if (
        field.magnitudes.length !== angles ||
        field.magnitudes.some((plane) => plane.length !== theta || plane.some((interior) => interior.length !== field.rows.length))
    ) {
        throw new Error('The field response sampling does not match the loaded equilibrium.');
    }
    const pointCount = nfp * angles * theta;
    if (!Number.isSafeInteger(pointCount) || pointCount <= 0 || pointCount > 2_000_000) {
        throw new Error('The interior surface exceeds the bounded viewer point limit.');
    }
    const positions = new Float32Array(pointCount * 3);
    const scalars = new Float32Array(pointCount);
    let point = 0;
    for (let period = 0; period < nfp; period++) {
        const periodRotation = (period * 2 * Math.PI) / nfp;
        for (let angle = 0; angle < angles; angle++) {
            const localPhi = (angle * 2 * Math.PI) / (angles * nfp);
            const cosPhi = Math.cos(periodRotation + localPhi);
            const sinPhi = Math.sin(periodRotation + localPhi);
            for (let thetaIndex = 0; thetaIndex < theta; thetaIndex++) {
                const offset = woutRzOffset(theta, levelCount, angle, thetaIndex, levelArrayIndex);
                const radius = snapshot.rz[offset];
                const height = snapshot.rz[offset + 1];
                if (!Number.isFinite(radius) || !Number.isFinite(height)) {
                    throw new Error('The loaded interior surface contains non-finite coordinates.');
                }
                const magnitude = field.magnitudes[angle][thetaIndex][fieldRowIndex];
                if (!Number.isFinite(magnitude) || magnitude < 0) {
                    throw new Error('The loaded field contains an invalid magnitude.');
                }
                positions[point * 3] = radius * cosPhi;
                positions[point * 3 + 1] = radius * sinPhi;
                positions[point * 3 + 2] = height;
                scalars[point] = magnitude;
                point++;
            }
        }
    }
    const rings = nfp * angles;
    // Two triangles per quad between adjacent rings and theta samples. Both
    // seams wrap modulo the full ring/sample counts so the torus stays closed.
    const quadCount = rings * theta;
    const indices = new Uint32Array(quadCount * 6);
    let cursor = 0;
    for (let ring = 0; ring < rings; ring++) {
        const nextRing = (ring + 1) % rings;
        for (let thetaIndex = 0; thetaIndex < theta; thetaIndex++) {
            const nextTheta = (thetaIndex + 1) % theta;
            const a = ring * theta + thetaIndex;
            const b = nextRing * theta + thetaIndex;
            const c = nextRing * theta + nextTheta;
            const d = ring * theta + nextTheta;
            indices[cursor++] = a;
            indices[cursor++] = b;
            indices[cursor++] = c;
            indices[cursor++] = a;
            indices[cursor++] = c;
            indices[cursor++] = d;
        }
    }
    return {
        levelIndex,
        fieldRowIndex,
        digest: field.digest,
        nfp,
        anglesPerPeriod: angles,
        thetaCount: theta,
        periodCount: nfp,
        positions,
        scalars,
        indices,
        pointCount,
        triangleCount: quadCount * 2
    };
}
