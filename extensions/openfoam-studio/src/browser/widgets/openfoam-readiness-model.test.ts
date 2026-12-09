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
import { customReadiness, readinessFixes, type CustomReadiness, type ProbeState } from './openfoam-readiness-model';

const buildTools = { blockMesh: true, checkMesh: true, ssh: true };

const writtenInventory = {
    success: true,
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
    ],
    findings: []
};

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
        expect(customReadiness({ action: 'local', probe, ...args }).findings.find(({ path }) => path === 'mpirun')?.suggestion).toContain(
            'Set MPI processes to 1'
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

    it('offers source review for a missing solver without Python or remote recovery', () => {
        const probe = checked(buildTools);
        const args = { mesh: { kind: 'block' as const }, solver: 'icoFoam' as const, processes: 1 };
        expect(customReadiness({ action: 'build', probe, ...args }).state).toBe('ready');
        const local = customReadiness({ action: 'local', probe, ...args });
        expect(local.state).toBe('blocked');
        expect(local.findings[0].path).toBe('icoFoam');
        expect(readinessFixes('local', local)).toEqual(['reviewSource', 'checkAgain']);
        expect(readinessFixes('local', local)).not.toContain('choosePython');
        expect(readinessFixes('local', local)).not.toContain('editRemote');
    });

    it('offers a Python environment fix when the saved-field reader is missing', () => {
        const fields = customReadiness({ action: 'fields', probe: checked({}), inventory: writtenInventory });
        expect(fields.state).toBe('blocked');
        expect(fields.requirements).toContainEqual({ kind: 'reader', name: 'PyVista and VTK', available: false });
        expect(readinessFixes('fields', fields)).toEqual(['choosePython', 'checkAgain']);
    });

    it('always offers remote profile recovery for remote actions', () => {
        const remote = customReadiness({ action: 'remote', probe: checked(buildTools), mesh: { kind: 'block' }, solver: 'icoFoam' });
        expect(remote.state).toBe('ready');
        expect(readinessFixes('remote', remote)).toEqual(['editRemote', 'testConnection', 'checkAgain']);
    });

    it('classifies required tools by runtime kind', () => {
        const local = customReadiness({
            action: 'local',
            probe: checked({ blockMesh: true, checkMesh: true, icoFoam: true }),
            mesh: { kind: 'block' },
            solver: 'icoFoam'
        });
        expect(local.requirements).toEqual([
            { kind: 'openfoam', name: 'blockMesh', available: true },
            { kind: 'openfoam', name: 'checkMesh', available: true },
            { kind: 'openfoam', name: 'icoFoam', available: true }
        ]);

        const remote = customReadiness({
            action: 'remote',
            probe: checked({
                gmshToFoam: true,
                checkMesh: true,
                ssh: true,
                'Gmsh Python package': true,
                'PyVista and VTK': true,
                SciPy: true
            }),
            mesh: { kind: 'gmsh' }
        });
        expect(remote.requirements).toEqual([
            { kind: 'openfoam', name: 'gmshToFoam', available: true },
            { kind: 'openfoam', name: 'checkMesh', available: true },
            { kind: 'remote', name: 'ssh', available: true },
            { kind: 'python', name: 'Gmsh Python package', available: true },
            { kind: 'reader', name: 'PyVista and VTK', available: true },
            { kind: 'python', name: 'SciPy', available: true }
        ]);

        const fields = customReadiness({ action: 'fields', probe: checked({ 'PyVista and VTK': true }), inventory: writtenInventory });
        expect(fields.requirements).toEqual([{ kind: 'reader', name: 'PyVista and VTK', available: true }]);
    });

    it('deduplicates and orders recovery actions, and offers no Python fix while checking', () => {
        const blocked = customReadiness({
            action: 'remote',
            probe: checked({ 'Gmsh Python package': false, 'PyVista and VTK': false, SciPy: false }),
            mesh: { kind: 'gmsh' }
        });
        expect(readinessFixes('remote', blocked)).toEqual(['choosePython', 'reviewSource', 'editRemote', 'testConnection', 'checkAgain']);

        const synthetic: CustomReadiness = {
            state: 'blocked',
            requirements: [
                { kind: 'python', name: 'SciPy', available: false },
                { kind: 'mesh', name: 'mesh', available: false },
                { kind: 'python', name: 'SciPy', available: false },
                { kind: 'reader', name: 'PyVista and VTK', available: false }
            ],
            tools: [],
            findings: []
        };
        expect(readinessFixes('local', synthetic)).toEqual(['choosePython', 'reviewSource', 'checkAgain']);

        const checking = customReadiness({ action: 'local', probe: { state: 'checking' } });
        expect(readinessFixes('local', checking)).toEqual([]);
        const stale: CustomReadiness = {
            state: 'checking',
            requirements: [
                { kind: 'python', name: 'SciPy', available: false },
                { kind: 'openfoam', name: 'blockMesh', available: false }
            ],
            tools: [],
            findings: []
        };
        expect(readinessFixes('local', stale)).toEqual([]);
        expect(readinessFixes('remote', stale)).toEqual(['editRemote', 'testConnection']);
        const remoteChecking = customReadiness({ action: 'remote', probe: { state: 'checking' } });
        expect(readinessFixes('remote', remoteChecking)).not.toContain('checkAgain');
    });

    it('offers only a recheck for a ready local action', () => {
        const local = customReadiness({
            action: 'local',
            probe: checked({ blockMesh: true, checkMesh: true, icoFoam: true }),
            mesh: { kind: 'block' },
            solver: 'icoFoam'
        });
        expect(local.state).toBe('ready');
        expect(readinessFixes('local', local)).toEqual(['checkAgain']);
    });

    it('maps a Python runtime failure to the environment fix', () => {
        const failed: ProbeState = {
            state: 'checked',
            result: {
                success: false,
                findings: [
                    {
                        severity: 'error',
                        code: 'openfoam.custom-case-failed',
                        message: 'Select a Python environment to work with OpenFOAM cases.'
                    }
                ]
            }
        };
        const local = customReadiness({ action: 'local', probe: failed, mesh: { kind: 'block' }, solver: 'icoFoam' });
        expect(local.requirements).toEqual([]);
        expect(readinessFixes('local', local)).toEqual(['choosePython', 'checkAgain']);
    });
});
