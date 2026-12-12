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

import type { CustomPatch, OpenFOAMCustomCase } from '../../common/openfoam-custom-state';
import type { OpenFOAMBoundaryInfo, OpenFOAMPatchInfo } from '../../common/openfoam-studio-protocol';

export const DEFAULT_BOUNDARY_REGION = 'default';

export function boundaryKey({ region, name }: { region: string; name: string }): string {
    return `${region}/${name}`;
}

export function boundaryLabel(item: OpenFOAMBoundaryInfo): string {
    const name = item.region === DEFAULT_BOUNDARY_REGION ? item.name : `${item.region} / ${item.name}`;
    const pair = item.pair ? ` · paired with ${item.pair.region} / ${item.pair.name}` : '';
    return `${name} · ${item.faces} ${item.faces === 1 ? 'face' : 'faces'}${pair}`;
}

/** Keep verified assignments by name and mark geometry changes before the next build. */
export function reconcileGmshBoundaries(
    previous: readonly CustomPatch[],
    current: readonly (OpenFOAMPatchInfo & { signature?: string })[],
    revisionChanged: boolean
): CustomPatch[] {
    const active = new Set(current.map(({ name }) => name));
    const existing = new Map(previous.map((patch) => [patch.name, patch]));
    const patches = current.map(({ name, faces, signature }): CustomPatch => {
        const prior = existing.get(name);
        const comparable = prior?.signature !== undefined && signature !== undefined;
        const changed =
            prior?.review !== undefined ||
            (prior?.faces !== undefined && prior.faces !== faces) ||
            (comparable ? prior.signature !== signature : revisionChanged);
        const geometrySignature = signature ?? (!revisionChanged && prior?.faces === faces ? prior.signature : undefined);
        return {
            name,
            faces,
            ...(geometrySignature ? { signature: geometrySignature } : {}),
            ...(prior?.role ? { role: prior.role } : {}),
            ...(prior?.thermal ? { thermal: prior.thermal } : {}),
            ...(prior?.role && changed ? { review: 'changed' } : {})
        };
    });
    return [...patches, ...previous.filter(({ name }) => !active.has(name)).map((patch) => ({ ...patch, review: 'missing' as const }))];
}

export function boundaryGeometryKey(draft: OpenFOAMCustomCase): string {
    const mesh = draft.mesh;
    if (mesh?.kind === 'gmsh') {
        const controls =
            draft.solver === 'chtMultiRegionFoam' ? [mesh.regional?.fluid, mesh.regional?.solid, mesh.regional?.interface] : [];
        return JSON.stringify(['gmsh', mesh.file, mesh.units ?? 'm', controls]);
    }
    return JSON.stringify([
        mesh,
        draft.patches?.map(({ name }) => name),
        draft.solver === 'chtMultiRegionFoam' ? [draft.solidLayer?.thickness, draft.solidLayer?.cells] : undefined
    ]);
}
