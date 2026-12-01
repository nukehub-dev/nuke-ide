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
// 3. Neither the name of the copyright holder nor the names of its
//    contributors may be used to endorse or promote products derived from
//    this software without specific prior written permission.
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
 * Advisory FESTIM mesh-quality summary.
 *
 * The mesher's quality report is never a hard gate: poor elements warn, and
 * only a mesh with no elements blocks a handoff because FESTIM cannot run it.
 *
 * @module nuke-cad/common
 */

import { NUKE_MESH_QUALITY_MAX_ASPECT_RATIO, NUKE_MESH_QUALITY_MIN_DIHEDRAL_DEG } from 'nuke-core/lib/common';
import type { MeshQualityReport } from './nuke-cad-protocol';

/** Counts, metrics, and advisory findings for one FEM mesh build. */
export interface FestimMeshQualityAssessment {
    readonly elementCount: number;
    readonly nodeCount: number;
    readonly blockCount: number;
    readonly sidesetCount: number;
    readonly quality?: MeshQualityReport['quality'];
    /** No volume elements: block the handoff (FESTIM cannot run an empty mesh). */
    readonly empty: boolean;
    /** At least one quality threshold was crossed. */
    readonly poor: boolean;
    readonly warnings: readonly string[];
}

/** Format a metric without trailing zeros. */
export function formatMeshQualityNumber(value: number, digits = 2): string {
    if (!Number.isFinite(value)) {
        return '—';
    }
    return value.toLocaleString(undefined, { maximumFractionDigits: digits });
}

/**
 * Summarize a mesh quality report for display and the handoff.
 *
 * A report may be the backend's structured `{ error }` payload when meshing
 * found no tetrahedra, so every field is read defensively.
 */
export function assessFestimMeshQuality(report: MeshQualityReport | undefined): FestimMeshQualityAssessment {
    const elementCount = report?.elementCount ?? 0;
    const nodeCount = report?.nodeCount ?? 0;
    const quality = report?.quality;
    const warnings: string[] = [];
    if (elementCount <= 0) {
        warnings.push('The mesh contains no volume elements; there is nothing to hand to FESTIM.');
    }
    if (quality !== undefined) {
        if (Number.isFinite(quality.minDihedralDeg) && quality.minDihedralDeg < NUKE_MESH_QUALITY_MIN_DIHEDRAL_DEG) {
            warnings.push(
                `Minimum dihedral angle ${formatMeshQualityNumber(quality.minDihedralDeg)}° is below ${NUKE_MESH_QUALITY_MIN_DIHEDRAL_DEG}°; ` +
                    'sliver elements can slow or prevent convergence.'
            );
        }
        if (Number.isFinite(quality.maxAspectRatio) && quality.maxAspectRatio > NUKE_MESH_QUALITY_MAX_ASPECT_RATIO) {
            warnings.push(
                `Maximum aspect ratio ${formatMeshQualityNumber(quality.maxAspectRatio)} is above ${NUKE_MESH_QUALITY_MAX_ASPECT_RATIO}; ` +
                    'elongated elements can slow or prevent convergence.'
            );
        }
    }
    return {
        elementCount,
        nodeCount,
        blockCount: report?.blocks?.length ?? 0,
        sidesetCount: report?.sidesets?.length ?? Object.keys(report?.facetTags ?? {}).length,
        ...(quality !== undefined ? { quality } : {}),
        empty: elementCount <= 0,
        poor: warnings.length > 0,
        warnings
    };
}
