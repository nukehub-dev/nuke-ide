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
 * Pure current-minus-reference field arithmetic and frame compatibility for
 * the linked run comparison. No DOM, Theia, or three.js imports: the
 * `NativeFieldSeriesWidget` owns loading, views, and props.
 */

/** One loaded cell array, independent of the VTK parser type. */
export interface NativeFieldDifferenceArrays {
    readonly name: string;
    readonly components: number;
    readonly values: ArrayLike<number>;
}

/** Why two arrays cannot be subtracted. */
export type NativeFieldDifferenceFailure =
    'empty' | 'name-mismatch' | 'component-count-mismatch' | 'length-mismatch' | 'shape-mismatch' | 'nonfinite' | 'invalid-component';

/** Successful subtraction: current minus reference, zero-centered range. */
export interface NativeFieldDifferenceSuccess {
    readonly success: true;
    readonly values: Float64Array;
    readonly components: number;
    /** Symmetric window, `[-maxAbs, maxAbs]`, or `[-1, 1]` when every difference is zero. */
    readonly range: [number, number];
    readonly maxAbs: number;
}

/** Rejected subtraction with a stable reason code and a displayable message. */
export interface NativeFieldDifferenceFailureResult {
    readonly success: false;
    readonly reason: NativeFieldDifferenceFailure;
    readonly message: string;
}

export type NativeFieldDifferenceResult = NativeFieldDifferenceSuccess | NativeFieldDifferenceFailureResult;

/** Deterministic window for an all-zero difference (never a zero-width range). */
export const ZERO_DIFFERENCE_RANGE: readonly [number, number] = [-1, 1];

function differenceFailure(reason: NativeFieldDifferenceFailure, message: string): NativeFieldDifferenceFailureResult {
    return { success: false, reason, message };
}

/**
 * Subtract `reference` from `current` tuple by tuple.
 *
 * Rejects mismatched names/component counts/lengths, malformed tuple shapes,
 * empty arrays, and any non-finite input or output value. The range is always
 * zero-centered so a diverging colormap preserves the sign and magnitude of
 * the difference; an all-zero result falls back to {@link ZERO_DIFFERENCE_RANGE}.
 */
export function computeFieldDifference(
    current: NativeFieldDifferenceArrays,
    reference: NativeFieldDifferenceArrays,
    component?: number
): NativeFieldDifferenceResult {
    if (current.name !== reference.name) {
        return differenceFailure('name-mismatch', `The fields differ (current "${current.name}", reference "${reference.name}").`);
    }
    if (current.components !== reference.components) {
        return differenceFailure(
            'component-count-mismatch',
            `The fields have different component counts (${current.components} and ${reference.components}).`
        );
    }
    if (current.values.length !== reference.values.length) {
        return differenceFailure(
            'length-mismatch',
            `The fields have different value counts (${current.values.length} and ${reference.values.length}).`
        );
    }
    if (!Number.isInteger(current.components) || current.components < 1 || current.values.length % current.components !== 0) {
        return differenceFailure('shape-mismatch', 'The field values do not match their component count.');
    }
    if (current.values.length === 0) {
        return differenceFailure('empty', 'The fields contain no values.');
    }
    if (component !== undefined && (!Number.isInteger(component) || component < 0 || component >= current.components)) {
        return differenceFailure('invalid-component', 'Select a valid vector component.');
    }
    const stride = component === undefined ? 1 : current.components;
    const values = new Float64Array(current.values.length / stride);
    let maxAbs = 0;
    for (let index = 0; index < values.length; index++) {
        const sourceIndex = index * stride + (component ?? 0);
        const currentValue = current.values[sourceIndex];
        const referenceValue = reference.values[sourceIndex];
        if (!Number.isFinite(currentValue) || !Number.isFinite(referenceValue)) {
            return differenceFailure('nonfinite', 'The fields contain non-finite values.');
        }
        const difference = currentValue - referenceValue;
        if (!Number.isFinite(difference)) {
            return differenceFailure('nonfinite', 'The field difference is not finite.');
        }
        values[index] = difference;
        maxAbs = Math.max(maxAbs, Math.abs(difference));
    }
    return {
        success: true,
        values,
        components: component === undefined ? current.components : 1,
        range: maxAbs > 0 ? [-maxAbs, maxAbs] : [ZERO_DIFFERENCE_RANGE[0], ZERO_DIFFERENCE_RANGE[1]],
        maxAbs
    };
}

/** Frame identity needed before subtracting two displayed fields. */
export interface NativeFieldDifferenceFrame {
    /** Physical write time in seconds; undefined while a frame is still loading. */
    readonly time?: number;
    /** True when {@link time} resolves to exactly one write in the source. */
    readonly timeUnambiguous: boolean;
    /** Visible region ids (order is ignored by the check). */
    readonly regions: readonly string[];
    /** Source-supplied ordered mesh identity; empty/missing means unverified cell order. */
    readonly orderedMeshId?: string;
    /** Cross-source quantity identity (association, dimensions, units, components). */
    readonly quantityId: string;
    /** Component count of the displayed array. */
    readonly components: number;
    /** Explicit component for signed vector differences. */
    readonly component?: number;
}

/** Compatibility verdict plus a concise, specific header reason when unavailable. */
export type NativeFieldDifferenceCompatibility = { readonly compatible: true } | { readonly compatible: false; readonly reason: string };

/**
 * Whether two displayed frames can be subtracted: same unambiguous physical
 * write, visible region set, non-empty ordered mesh identity, quantity, and
 * component count. Region order never matters.
 */
export function checkFieldDifferenceCompatibility(
    current: NativeFieldDifferenceFrame,
    reference: NativeFieldDifferenceFrame
): NativeFieldDifferenceCompatibility {
    const incompatible = (reason: string): NativeFieldDifferenceCompatibility => ({ compatible: false, reason });
    if (current.time === undefined || reference.time === undefined) {
        return incompatible('Waiting for both selected frames.');
    }
    if (!current.timeUnambiguous || !reference.timeUnambiguous) {
        return incompatible('The displayed time is ambiguous in one of the runs.');
    }
    if (current.time !== reference.time) {
        return incompatible('The panes show different physical times.');
    }
    if (!sameRegions(current.regions, reference.regions)) {
        return incompatible('The panes show different regions.');
    }
    if (!current.orderedMeshId || !reference.orderedMeshId) {
        return incompatible('Mesh identity is unavailable, so cell order is not verified.');
    }
    if (current.orderedMeshId !== reference.orderedMeshId) {
        return incompatible('The exported meshes or cell order differ.');
    }
    if (current.quantityId !== reference.quantityId) {
        return incompatible('The panes show different quantities.');
    }
    if (current.components !== reference.components) {
        return incompatible('The panes show different component counts.');
    }
    if (
        current.components > 1 &&
        (current.component === undefined ||
            !Number.isInteger(current.component) ||
            current.component < 0 ||
            current.component >= current.components ||
            current.component !== reference.component)
    ) {
        return incompatible('Select the same explicit vector component in both panes.');
    }
    return { compatible: true };
}

function sameRegions(current: readonly string[], reference: readonly string[]): boolean {
    if (current.length !== reference.length) {
        return false;
    }
    const ids = new Set(reference);
    return current.every((id) => ids.has(id));
}
