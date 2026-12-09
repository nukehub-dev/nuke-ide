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
import { customReadiness, type ProbeState } from './openfoam-readiness-model';

const buildTools = { blockMesh: true, checkMesh: true, ssh: true };

function checked(tools: Record<string, boolean>): ProbeState {
    return { state: 'checked', result: { success: true, tools, findings: [] } };
}

describe('action-specific OpenFOAM readiness', () => {
    it('keeps local solver and MPI tools out of mesh and remote preparation', () => {
        const args = { mesh: { kind: 'block' as const }, solver: 'icoFoam' as const, processes: 2 };
        const probe = checked(buildTools);
        expect(customReadiness({ action: 'build', probe, ...args }).state).toBe('ready');
        expect(customReadiness({ action: 'remote', probe, ...args }).state).toBe('ready');
        expect(customReadiness({ action: 'local', probe, ...args }).findings.map(({ path }) => path)).toEqual([
            'icoFoam',
            'decomposePar',
            'mpirun',
            'reconstructPar'
        ]);
        expect(customReadiness({ action: 'local', probe: checked({ ...buildTools, icoFoam: true }), ...args, processes: 1 }).state).toBe(
            'ready'
        );
    });

    it('checks mesh inputs independently from an existing continuation', () => {
        const probe = checked({ chtMultiRegionFoam: true, gmshToFoam: true, checkMesh: true, 'Gmsh Python package': false });
        expect(customReadiness({ action: 'build', probe, mesh: { kind: 'gmsh' } }).findings[0].path).toBe('Gmsh Python package');
        expect(
            customReadiness({ action: 'build', probe, mesh: { kind: 'block' }, solver: 'chtMultiRegionFoam' }).findings.map(
                ({ path }) => path
            )
        ).toContain('splitMeshRegions');
        expect(customReadiness({ action: 'continuation', probe, solver: 'chtMultiRegionFoam' }).state).toBe('ready');
    });

    it('waits for the owned field inventory and requires only the reader for viewing', () => {
        const probe = checked({ 'PyVista and VTK': true });
        expect(customReadiness({ action: 'fields', probe }).state).toBe('checking');
        const empty = { success: true, regions: [], findings: [] };
        expect(customReadiness({ action: 'fields', probe, inventory: empty }).findings[0].code).toBe('openfoam.no-written-fields');
        const inventory = {
            ...empty,
            regions: [
                {
                    id: 'default',
                    label: 'Default',
                    times: [
                        {
                            id: '0.1',
                            value: 0.1,
                            fields: [
                                {
                                    name: 'T',
                                    label: 'Temperature',
                                    unit: 'K',
                                    association: 'cell' as const,
                                    dimensions: [],
                                    components: 1 as const
                                }
                            ]
                        }
                    ]
                }
            ]
        };
        expect(customReadiness({ action: 'fields', probe, inventory }).state).toBe('ready');
        expect(customReadiness({ action: 'fields', probe: checked({}), inventory }).findings[0].path).toBe('PyVista and VTK');
    });
});
