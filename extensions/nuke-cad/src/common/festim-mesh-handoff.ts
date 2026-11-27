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
 * Build a neutral FESTIM mesh handoff from a completed CAD export build.
 *
 * @module nuke-cad/common
 */

import { NUKE_MESH_HANDOFF_VERSION, type NukeCadMeshHandoff } from 'nuke-core/lib/common';
import type { DocumentUnits } from './cad-document';
import type { GeometryBuildResult } from './nuke-cad-protocol';

/** Result of converting a CAD build result into a handoff payload. */
export interface FestimMeshHandoffResult {
    readonly handoff?: NukeCadMeshHandoff;
    readonly error?: string;
}

/**
 * Convert CAD document units to the metre scale FESTIM expects.
 *
 * nuke-cad model units are centimetres unless a document declares otherwise;
 * the parameterless script path therefore defaults to 0.01. A unitless
 * document is the legacy centimetre convention.
 */
export function festimLengthScale(units: DocumentUnits | undefined): number {
    switch (units) {
        case 'mm':
            return 0.001;
        case 'm':
            return 1;
        case 'cm':
        default:
            return 0.01;
    }
}

/**
 * Convert a CAD build result into a FESTIM handoff, or explain what is missing.
 *
 * The export build must have written the XDMF volume/facet pair and its mesh
 * report must carry the renamed grid/tag datasets; otherwise FESTIM's
 * `MeshFromXDMF` cannot read the files.
 *
 * @param sourceDocument - CAD document, script, or STEP the mesh came from.
 * @param result - Completed CAD export build.
 */
export function buildFestimMeshHandoff(sourceDocument: string | undefined, result: GeometryBuildResult): FestimMeshHandoffResult {
    if (result.success !== true) {
        return { error: result.error ?? 'The CAD build failed.' };
    }
    if (result.meshSuccess === false) {
        return { error: result.meshError ?? 'The FEM mesh export failed.' };
    }
    const xdmf = result.meshReport?.xdmf;
    if (result.xdmfPath === undefined || result.facetXdmfPath === undefined || xdmf === undefined) {
        return { error: 'The build did not write an XDMF volume/facet pair.' };
    }
    const blockDimension = result.meshReport?.blocks.find((block) => block.dimension === 2 || block.dimension === 3)?.dimension;
    const meshDimension = blockDimension === 2 || blockDimension === 3 ? blockDimension : undefined;
    return {
        handoff: {
            version: NUKE_MESH_HANDOFF_VERSION,
            ...(sourceDocument !== undefined ? { sourceDocument } : {}),
            volumeFile: result.xdmfPath,
            facetFile: result.facetXdmfPath,
            meshName: xdmf.meshName,
            volumeMeshtagsName: xdmf.volumeTagName,
            surfaceMeshtagsName: xdmf.facetTagName,
            ...(result.meshReport?.volumeTags !== undefined ? { volumeTags: result.meshReport.volumeTags } : {}),
            ...(result.meshReport?.facetTags !== undefined ? { facetTags: result.meshReport.facetTags } : {}),
            ...(meshDimension !== undefined ? { meshDimension } : {}),
            coordinateSystem: 'cartesian'
        }
    };
}
