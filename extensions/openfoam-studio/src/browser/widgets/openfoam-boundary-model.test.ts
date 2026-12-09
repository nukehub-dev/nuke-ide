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
import { newCustomCase, customProjectFindings } from '../../common/openfoam-custom-state';
import type { CustomPatch, OpenFOAMCustomCase } from '../../common/openfoam-custom-state';
import { boundaryGeometryKey, boundaryKey, boundaryLabel, reconcileGmshBoundaries } from './openfoam-boundary-model';

describe('boundary assignments', () => {
    it('preserves identical faces, and flags changed and removed names on a replaced mesh', () => {
        const previous: CustomPatch[] = [
            { name: 'feed', role: 'inlet', faces: 2, signature: 'old' },
            { name: 'drain', role: 'outlet', faces: 2, signature: 'same' },
            { name: 'oldWall', role: 'wall', faces: 8 }
        ];
        const next = reconcileGmshBoundaries(
            previous,
            [
                { name: 'drain', type: 'patch', faces: 2, signature: 'same' },
                { name: 'feed', type: 'patch', faces: 2, signature: 'moved' },
                { name: 'sides', type: 'wall', faces: 8 }
            ],
            true
        );
        expect(next).toEqual([
            { name: 'drain', role: 'outlet', faces: 2, signature: 'same' },
            { name: 'feed', role: 'inlet', faces: 2, signature: 'moved', review: 'changed' },
            { name: 'sides', faces: 8 },
            { name: 'oldWall', role: 'wall', faces: 8, review: 'missing' }
        ]);
    });

    it('keeps incomplete Gmsh assignments savable and blocks the build', () => {
        const draft = {
            ...newCustomCase('Channel'),
            mesh: { kind: 'gmsh' as const, file: 'channel.msh', revision: 'a'.repeat(64) + ':m' },
            patches: [
                { name: 'feed', faces: 2 },
                { name: 'drain', role: 'outlet' as const, faces: 2, signature: 'b'.repeat(64) }
            ]
        };
        expect(customProjectFindings(draft)).toEqual([]);
        expect(customProjectFindings(draft, true).map((finding) => finding.message)).toContain('Assign a role to feed.');
    });

    it('keeps regional names distinct and identifies the interface mate', () => {
        const boundary = {
            name: 'interface',
            region: 'fluid',
            faces: 2,
            type: 'mappedWall',
            tag: 1,
            locked: true,
            pair: { region: 'solid', name: 'interface' }
        };
        expect(boundaryKey(boundary)).not.toBe(boundaryKey({ ...boundary, region: 'solid' }));
        expect(boundaryLabel(boundary)).toContain('paired with solid / interface');
    });

    it('invalidates the regional preview when the fluid and solid volume assignments swap', () => {
        const mesh = {
            kind: 'gmsh' as const,
            file: 'channel.msh',
            units: 'mm' as const,
            regional: { fluid: 'water', solid: 'cover', interface: 'contact' }
        };
        const draft: OpenFOAMCustomCase = { ...newCustomCase('Channel'), solver: 'chtMultiRegionFoam', mesh };
        const swapped = { ...mesh, regional: { ...mesh.regional, fluid: 'cover', solid: 'water' } };
        expect(boundaryGeometryKey(draft)).not.toEqual(boundaryGeometryKey({ ...draft, mesh: swapped }));
        expect(customProjectFindings({ ...draft, processes: 2 }, true).map(({ message }) => message)).toContain(
            'Named fluid–solid meshes use one OpenFOAM process.'
        );
    });
});
