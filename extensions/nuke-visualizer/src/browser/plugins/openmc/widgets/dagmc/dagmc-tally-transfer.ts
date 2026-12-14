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
 * Pure tally-drape transfer helpers for the DAGMC viewer: which tally array
 * the smooth raycast can pack, the cache key behind its opacity histogram,
 * and the Viewer Settings snapshot shape for the drape's own (second)
 * transfer state. The widget module itself cannot load in the node test
 * environment (Theia/lumino DOM at import time), so — like the other
 * `dagmc-*.ts` models — the testable logic lives here and the widget only
 * wires scene objects around it.
 */

import type { ScalarMapping } from '../../../../viewer-core/scalar-mapping';
import { parseColorBy } from '../../../../viewer-core/viewer-toolbar-model';
import {
    normalizeVolumeCropBox,
    type VolumeCropBox,
    type VolumeOpacityHistogram,
    type VolumeTransferOptions
} from '../../../../viewer-core/volume-transfer';
import type { ViewerTallyVolumeSettings } from '../../../../viewer-settings/viewer-settings-model';

/** Structural tally-array view the smooth path resolves (cell arrays only). */
export interface TallyVolumeArrayLike {
    readonly name: string;
    readonly association: string;
    readonly components: number;
    readonly values: ArrayLike<number>;
}

/** Resolved smooth-packable tally array plus its per-tuple count. */
export interface ResolvedTallyVolumeArray {
    readonly array: TallyVolumeArrayLike;
    readonly tupleCount: number;
}

/**
 * Resolve the tally array the smooth raycast would pack for `colorBy`: the
 * named array must be a cell array with exactly one tuple per tally grid
 * cell. Solid Color, categorical modes, point arrays, missing arrays, and
 * tuple-count mismatches resolve to undefined (boxes-only state). Pure.
 */
export function resolveTallyVolumeCellArray(
    arrays: readonly TallyVolumeArrayLike[],
    colorBy: string,
    dims: readonly [number, number, number]
): ResolvedTallyVolumeArray | undefined {
    const selection = parseColorBy(colorBy);
    if (selection.kind === 'solid' || selection.arrayName === null) {
        return undefined;
    }
    const array = arrays.find((entry) => entry.name === selection.arrayName);
    if (!array || array.association !== 'cell') {
        return undefined;
    }
    const tupleCount = Math.floor(array.values.length / Math.max(1, array.components));
    const nCells = dims[0] * dims[1] * dims[2];
    return tupleCount === nCells ? { array, tupleCount } : undefined;
}

/**
 * Cache identity for the drape opacity histogram: array identity, scalar
 * component, and the display mapping (range/log) the bins are computed
 * against. Equal keys reuse the cached histogram; any change recomputes it
 * once at pack/recolor time. Pure.
 */
export function tallyVolumeHistogramKey(
    array: Pick<TallyVolumeArrayLike, 'name' | 'components' | 'values'>,
    component: number,
    mapping: Pick<ScalarMapping, 'range' | 'logScale'>
): string {
    return `${array.name}:${array.components}:${array.values.length}:${component}:${mapping.range[0]}:${mapping.range[1]}:${mapping.logScale}`;
}

/** Inputs for one tally-volume settings snapshot section. */
export interface TallyVolumeSnapshotInput {
    readonly visible: boolean;
    readonly smooth: boolean;
    /** Whether the grid + mapped cell array resolve (see {@link resolveTallyVolumeCellArray}). */
    readonly smoothAvailable: boolean;
    /** The drape's own transfer state (stops/blend/shade/crop). */
    readonly transfer: VolumeTransferOptions;
    /** Tally grid extent; absent when no tally grid is loaded. */
    readonly grid?: Pick<VolumeCropBox, 'min' | 'max'>;
    /** Cached display-intensity histogram (already key/gate checked by the caller). */
    readonly histogram?: VolumeOpacityHistogram;
}

/**
 * Assemble the snapshot's tally-volume section additively: the legacy
 * `visible`/`smooth` pair always rides along, transfer fields mirror the
 * native volume section, and with a grid the effective crop (full extent
 * when no crop is stored) plus its extent are always reported. Pure.
 */
export function buildTallyVolumeSettings(input: TallyVolumeSnapshotInput): ViewerTallyVolumeSettings {
    const { grid } = input;
    return {
        visible: input.visible,
        smooth: input.smooth,
        smoothAvailable: input.smoothAvailable,
        opacityStops: input.transfer.opacityStops,
        blendMode: input.transfer.blendMode,
        shade: input.transfer.shade,
        ...(grid
            ? {
                  crop: normalizeVolumeCropBox(input.transfer.crop, grid.min, grid.max),
                  cropExtent: {
                      min: [grid.min[0], grid.min[1], grid.min[2]] as [number, number, number],
                      max: [grid.max[0], grid.max[1], grid.max[2]] as [number, number, number]
                  }
              }
            : {}),
        ...(input.histogram ? { histogram: input.histogram } : {})
    };
}
